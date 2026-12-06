import * as cdk from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecr_assets from 'aws-cdk-lib/aws-ecr-assets';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import { ContextEnvironmentConfig } from '../stack-config';
import { BOT_CONFIG_S3_KEY, TAK_PORTS } from '../utils/constants';

export interface BotServiceProps {
  envConfig: ContextEnvironmentConfig;
  stackNameComponent: string;
  vpc: ec2.IVpc;
  cluster: ecs.ICluster;
  securityGroup: ec2.ISecurityGroup;
  kmsKey: kms.IKey;
  /** ARN of the BaseInfra config bucket (token) */
  configBucketArn: string;
  /** Name of the ECR repository in the BaseInfra stack. Required when usePreBuiltImages is true. */
  ecrRepositoryName?: string;
  /** Host the bot connects to: the takServer.hostOverride or the TakServiceName export */
  takHost: string;
}

/**
 * The bot service: one Fargate task that holds one TAK connection per enabled bot.
 * The bot config is a file in S3 that the task reads once at start.
 */
export class BotService extends Construct {
  public readonly service: ecs.FargateService;
  public readonly taskDefinition: ecs.FargateTaskDefinition;
  public readonly taskRole: iam.Role;
  public readonly logGroup: logs.LogGroup;
  /** Secrets Manager name prefix. Passwords live under `<prefix>/password/`, certificates under `<prefix>/cert/`. */
  public readonly secretPrefix: string;
  public readonly configBucketName: string;
  public readonly configObjectArn: string;

  constructor(scope: Construct, id: string, props: BotServiceProps) {
    super(scope, id);

    const stack = cdk.Stack.of(this);
    const { envConfig, stackNameComponent } = props;
    const stackId = `TAK-${stackNameComponent}-AiInfra`;

    this.secretPrefix = `${stackId}/bots`;
    this.configBucketName = cdk.Fn.select(5, cdk.Fn.split(':', props.configBucketArn));
    this.configObjectArn = `${props.configBucketArn}/${BOT_CONFIG_S3_KEY}`;

    this.logGroup = new logs.LogGroup(this, 'BotLogGroup', {
      logGroupName: `/aws/ecs/${stackId}-Bot`,
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // =================
    // IAM
    // =================
    this.taskRole = new iam.Role(this, 'BotTaskRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
      description: `${stackId} bot task role`,
    });

    const secretArn = (path: string): string =>
      stack.formatArn({
        service: 'secretsmanager',
        resource: 'secret',
        resourceName: `${this.secretPrefix}/${path}/*`,
        arnFormat: cdk.ArnFormat.COLON_RESOURCE_NAME,
      });

    // Config file: the one object, read only
    this.taskRole.addToPolicy(new iam.PolicyStatement({
      sid: 'ReadBotConfig',
      actions: ['s3:GetObject'],
      resources: [this.configObjectArn],
    }));
    // The provisioner writes the account passwords, the bot only reads them
    this.taskRole.addToPolicy(new iam.PolicyStatement({
      sid: 'ReadBotPasswords',
      actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
      resources: [secretArn('password')],
    }));
    // The bot enrolls for its own certificate and keeps it in a secret
    this.taskRole.addToPolicy(new iam.PolicyStatement({
      sid: 'ManageBotCertificates',
      actions: [
        'secretsmanager:GetSecretValue',
        'secretsmanager:DescribeSecret',
        'secretsmanager:CreateSecret',
        'secretsmanager:PutSecretValue',
        'secretsmanager:TagResource',
      ],
      resources: [secretArn('cert')],
    }));
    this.taskRole.addToPolicy(new iam.PolicyStatement({
      sid: 'UseSecretsKey',
      actions: ['kms:Decrypt', 'kms:GenerateDataKey', 'kms:DescribeKey'],
      resources: [props.kmsKey.keyArn],
    }));

    const bedrock = envConfig.bedrock;
    const bedrockRegion = bedrock?.region ?? stack.region;
    const agentIds = bedrock?.agentIds ?? [];
    const agentRuntimeIds = bedrock?.agentRuntimeIds ?? [];
    const knowledgeBaseIds = bedrock?.knowledgeBaseIds ?? [];
    if (agentIds.length > 0) {
      this.taskRole.addToPolicy(new iam.PolicyStatement({
        sid: 'InvokeConfiguredAgents',
        actions: ['bedrock:InvokeAgent'],
        resources: agentIds.map((agentId) => `arn:${stack.partition}:bedrock:${bedrockRegion}:${stack.account}:agent-alias/${agentId}/*`),
      }));
    }
    if (agentRuntimeIds.length > 0) {
      const runtimeArn = (id: string): string => `arn:${stack.partition}:bedrock-agentcore:${bedrockRegion}:${stack.account}:runtime/${id}`;
      this.taskRole.addToPolicy(new iam.PolicyStatement({
        sid: 'InvokeConfiguredAgentRuntimes',
        actions: ['bedrock-agentcore:InvokeAgentRuntime'],
        // The runtime and its endpoints (DEFAULT, or a named one)
        resources: agentRuntimeIds.flatMap((id) => [runtimeArn(id), `${runtimeArn(id)}/runtime-endpoint/*`]),
      }));
    }
    if (knowledgeBaseIds.length > 0) {
      this.taskRole.addToPolicy(new iam.PolicyStatement({
        sid: 'RetrieveConfiguredKnowledgeBases',
        actions: ['bedrock:Retrieve'],
        resources: knowledgeBaseIds.map((id) => `arn:${stack.partition}:bedrock:${bedrockRegion}:${stack.account}:knowledge-base/${id}`),
      }));
    }
    if (agentIds.length === 0 && agentRuntimeIds.length === 0 && knowledgeBaseIds.length === 0) {
      cdk.Annotations.of(this).addWarning(
        'bedrock.agentIds, bedrock.agentRuntimeIds and bedrock.knowledgeBaseIds are empty: the bot role has no Bedrock permissions, so no bot can call an agent.',
      );
    } else if (agentIds.length === 0 && agentRuntimeIds.length === 0) {
      cdk.Annotations.of(this).addWarning('bedrock.agentIds and bedrock.agentRuntimeIds are empty: the bot role cannot invoke any agent.');
    }

    const executionRole = new iam.Role(this, 'BotExecutionRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AmazonECSTaskExecutionRolePolicy')],
    });

    // =================
    // TASK AND CONTAINER
    // =================
    this.taskDefinition = new ecs.FargateTaskDefinition(this, 'BotTaskDef', {
      cpu: envConfig.ecs.taskCpu,
      memoryLimitMiB: envConfig.ecs.taskMemory,
      runtimePlatform: {
        cpuArchitecture: ecs.CpuArchitecture.ARM64,
        operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
      },
      taskRole: this.taskRole,
      executionRole,
    });

    let image: ecs.ContainerImage;
    if (envConfig.usePreBuiltImages) {
      if (!props.ecrRepositoryName) {
        throw new Error('ecrRepositoryName is required when usePreBuiltImages is true');
      }
      const tag = envConfig.bot?.imageTag ?? 'latest';
      image = ecs.ContainerImage.fromRegistry(
        `${stack.account}.dkr.ecr.${stack.region}.amazonaws.com/${props.ecrRepositoryName}:${tag}`,
      );
    } else {
      const asset = new ecr_assets.DockerImageAsset(this, 'BotDockerAsset', {
        directory: '.',
        file: 'docker/ai-infra/Dockerfile',
        // Fargate task runs on ARM64
        platform: ecr_assets.Platform.LINUX_ARM64,
        exclude: [
          'node_modules/**',
          'cdk.out/**',
          '.cdk.staging/**',
          '.git/**',
          '.agents/**',
          'test/**',
          'docs/**',
          'service/node_modules/**',
          'service/dist/**',
          'service/test/**',
          'config/**',
          'scripts/**',
          '.github/**',
          'lib/**',
          'bin/**',
          '**/.DS_Store',
        ],
      });
      image = ecs.ContainerImage.fromDockerImageAsset(asset);
    }

    const environment: Record<string, string> = {
      CONFIG_BUCKET: this.configBucketName,
      CONFIG_KEY: BOT_CONFIG_S3_KEY,
      SECRET_PREFIX: this.secretPrefix,
      TAK_HOST: props.takHost,
      TAK_COT_PORT: String(TAK_PORTS.COT),
      TAK_ENROLL_PORT: String(TAK_PORTS.ENROLLMENT),
      TAK_API_PORT: String(TAK_PORTS.API),
      KMS_KEY_ARN: props.kmsKey.keyArn,
      ENVIRONMENT_NAME: stackNameComponent,
      LOG_LEVEL: envConfig.ecs.enableDetailedLogging ? 'debug' : 'info',
    };
    if (envConfig.takServer?.tlsServerName) {
      environment.TAK_TLS_SERVER_NAME = envConfig.takServer.tlsServerName;
    }

    this.taskDefinition.addContainer('BotContainer', {
      image,
      essential: true,
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'bot', logGroup: this.logGroup }),
      environment,
      // The bot touches a heartbeat file every 10 s; the check passes while it is under 60 s old
      healthCheck: {
        command: ['CMD', 'node', 'dist/src/healthcheck.js'],
        interval: cdk.Duration.seconds(30),
        timeout: cdk.Duration.seconds(5),
        retries: 3,
        startPeriod: cdk.Duration.seconds(60),
      },
    });

    // =================
    // SERVICE
    // =================
    this.service = new ecs.FargateService(this, 'BotService', {
      // A fixed name: the restart command in docs/CONFIG.md and scripts/upload-config.sh uses it
      serviceName: `${stackId}-Bot`,
      cluster: props.cluster,
      taskDefinition: this.taskDefinition,
      desiredCount: envConfig.ecs.desiredCount,
      // One task only: stop the old task before the new one starts, so no bot connects twice
      minHealthyPercent: 0,
      maxHealthyPercent: 100,
      circuitBreaker: { rollback: true },
      assignPublicIp: false,
      vpcSubnets: { subnets: props.vpc.privateSubnets },
      securityGroups: [props.securityGroup],
      enableExecuteCommand: envConfig.ecs.enableEcsExec ?? false,
    });
  }
}
