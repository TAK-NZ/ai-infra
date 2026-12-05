import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { StackProps, Fn } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as kms from 'aws-cdk-lib/aws-kms';

import { ContextEnvironmentConfig } from './stack-config';
import { validateEnvType, validateStackName, validateBotConfig } from './utils/validation';
import {
  createBaseImportValue,
  createTakImportValue,
  createAuthImportValue,
  BASE_EXPORT_NAMES,
  TAK_EXPORT_NAMES,
  AUTH_EXPORT_NAMES,
} from './cloudformation-imports';
import { BotSecurityGroups } from './constructs/bot-security-groups';
import { BotService } from './constructs/bot-service';
import { BotMonitoring } from './constructs/bot-monitoring';
import { BotProvisioner } from './constructs/bot-provisioner';
import { registerOutputs } from './outputs';
import { BOT_CONFIG_S3_KEY } from './utils/constants';

export interface AiInfraStackProps extends StackProps {
  environment: 'prod' | 'dev-test';
  envConfig: ContextEnvironmentConfig;
}

/**
 * Main CDK stack for the TAK AI layer (TAK-GPT bot service).
 *
 * Foundational resources (VPC, ECS cluster, KMS key, config bucket, ECR) are imported
 * from BaseInfra. The stack runs one Fargate task that holds one TAK connection per
 * enabled bot, an alarm on bots that are not ready, and optionally a custom resource
 * that creates the bots' Authentik accounts at deploy time.
 */
export class AiInfraStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: AiInfraStackProps) {
    super(scope, id, {
      ...props,
      description: 'TAK AI Layer - TAK-GPT bot service',
    });

    // Validate configuration early
    validateEnvType(props.environment);
    validateStackName(props.envConfig.stackName);
    validateBotConfig(props.envConfig);

    const { envConfig } = props;
    const stackNameComponent = envConfig.stackName;
    const region = cdk.Stack.of(this).region;

    // =================
    // IMPORT BASE INFRASTRUCTURE RESOURCES
    // =================

    const vpc = ec2.Vpc.fromVpcAttributes(this, 'VPC', {
      vpcId: Fn.importValue(createBaseImportValue(stackNameComponent, BASE_EXPORT_NAMES.VPC_ID)),
      availabilityZones: [region + 'a', region + 'b'],
      privateSubnetIds: [
        Fn.importValue(createBaseImportValue(stackNameComponent, BASE_EXPORT_NAMES.SUBNET_PRIVATE_A)),
        Fn.importValue(createBaseImportValue(stackNameComponent, BASE_EXPORT_NAMES.SUBNET_PRIVATE_B))
      ],
      vpcCidrBlock: Fn.importValue(createBaseImportValue(stackNameComponent, BASE_EXPORT_NAMES.VPC_CIDR_IPV4))
    });

    // Shared ECS cluster
    const ecsCluster = ecs.Cluster.fromClusterAttributes(this, 'EcsCluster', {
      clusterName: Fn.importValue(createBaseImportValue(stackNameComponent, BASE_EXPORT_NAMES.ECS_CLUSTER_NAME)),
      clusterArn: Fn.importValue(createBaseImportValue(stackNameComponent, BASE_EXPORT_NAMES.ECS_CLUSTER)),
      vpc,
      securityGroups: [],
    });

    // KMS key for secrets encryption
    const kmsKey = kms.Key.fromKeyArn(this, 'KmsKey',
      Fn.importValue(createBaseImportValue(stackNameComponent, BASE_EXPORT_NAMES.KMS_KEY))
    );

    const configBucketArn = Fn.importValue(createBaseImportValue(stackNameComponent, BASE_EXPORT_NAMES.S3_ENV_CONFIG));

    // ECR repository of the pre-built bot image
    const ecrRepositoryName = envConfig.usePreBuiltImages
      ? cdk.Token.asString(Fn.select(1, Fn.split('/', Fn.importValue(createBaseImportValue(stackNameComponent, BASE_EXPORT_NAMES.ECR_REPO)))))
      : undefined;

    // TAK Server is reached through its public service name unless a host is configured
    const takHost = envConfig.takServer?.hostOverride
      ?? Fn.importValue(createTakImportValue(stackNameComponent, TAK_EXPORT_NAMES.TAK_SERVICE_NAME));

    // =================
    // BOT SERVICE
    // =================
    const securityGroups = new BotSecurityGroups(this, 'SecurityGroups', { vpc, stackNameComponent });

    const botService = new BotService(this, 'BotService', {
      envConfig,
      stackNameComponent,
      vpc,
      cluster: ecsCluster,
      securityGroup: securityGroups.botSecurityGroup,
      kmsKey,
      configBucketArn,
      ecrRepositoryName,
      takHost,
    });

    const monitoring = new BotMonitoring(this, 'Monitoring', { envConfig, stackNameComponent });

    // =================
    // AUTHENTIK PROVISIONER (off unless provisioner.enabled)
    // =================
    let provisioner: BotProvisioner | undefined;
    if (envConfig.provisioner?.enabled) {
      provisioner = new BotProvisioner(this, 'Provisioner', {
        stackNameComponent,
        kmsKey,
        configBucketName: botService.configBucketName,
        configObjectArn: botService.configObjectArn,
        secretPrefix: botService.secretPrefix,
        authentikUrl: Fn.importValue(createAuthImportValue(stackNameComponent, AUTH_EXPORT_NAMES.AUTHENTIK_URL)),
        // AuthInfra exports AuthentikAiInfraTokenArn (the scoped token of tak-aiinfra-setup.yaml).
        // provisioner.authentikTokenSecretArn overrides it, for an AuthInfra that does not have it yet
        authentikTokenSecretArn: envConfig.provisioner.authentikTokenSecretArn
          ?? Fn.importValue(createAuthImportValue(stackNameComponent, AUTH_EXPORT_NAMES.AUTHENTIK_AI_INFRA_TOKEN)),
        groupPrefix: envConfig.provisioner.groupPrefix ?? 'tak_',
        revision: envConfig.provisioner.revision ?? 'unset',
      });
      // The accounts and password secrets must exist before the task starts
      botService.service.node.addDependency(provisioner);
    }

    // =================
    // OUTPUTS
    // =================
    registerOutputs({
      stack: this,
      stackName: id,
      botServiceArn: botService.service.serviceArn,
      botLogGroupName: botService.logGroup.logGroupName,
      botSecretPrefix: botService.secretPrefix,
      configObjectUri: `s3://${botService.configBucketName}/${BOT_CONFIG_S3_KEY}`,
      provisionerFunctionArn: provisioner?.function.functionArn,
      alarmTopicArn: monitoring.topic.topicArn,
    });
  }
}
