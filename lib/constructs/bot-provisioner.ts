import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as cr from 'aws-cdk-lib/custom-resources';
import { Construct } from 'constructs';
import { BOT_CONFIG_S3_KEY } from '../utils/constants';

export interface BotProvisionerProps {
  stackNameComponent: string;
  kmsKey: kms.IKey;
  configBucketName: string;
  /** ARN of the config object the provisioner reads */
  configObjectArn: string;
  /** Secrets Manager name prefix of the bot secrets (`<prefix>/password/` is the only part the provisioner may write) */
  secretPrefix: string;
  authentikUrl: string;
  /** Secret that holds the scoped Authentik API token */
  authentikTokenSecretArn: string;
  /** Prefix of the Authentik group names (TAK Server strips it from the group name) */
  groupPrefix: string;
  /** Changing this value makes CloudFormation run the provisioner again */
  revision: string;
}

/**
 * Deploy-time provisioning of the bot accounts in Authentik: a Lambda-backed custom resource.
 * It runs on create and update and does nothing on delete. Only this Lambda reads the Authentik token.
 * It can write the password secrets and cannot touch the certificate secrets.
 */
export class BotProvisioner extends Construct {
  public readonly function: nodejs.NodejsFunction;
  public readonly resource: cdk.CustomResource;

  constructor(scope: Construct, id: string, props: BotProvisionerProps) {
    super(scope, id);

    const stack = cdk.Stack.of(this);
    const stackId = `TAK-${props.stackNameComponent}-AiInfra`;

    this.function = new nodejs.NodejsFunction(this, 'ProvisionerFunction', {
      entry: path.join(__dirname, '..', '..', 'service', 'src', 'provisioner', 'handler.ts'),
      handler: 'onEvent',
      depsLockFilePath: path.join(__dirname, '..', '..', 'service', 'package-lock.json'),
      runtime: lambda.Runtime.NODEJS_22_X,
      timeout: cdk.Duration.minutes(5),
      memorySize: 256,
      description: `${stackId} creates the Authentik service accounts of the bots`,
      logGroup: new logs.LogGroup(this, 'ProvisionerLogGroup', {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
      bundling: {
        minify: true,
        // The Node 22 runtime ships the AWS SDK v3
        externalModules: ['@aws-sdk/*'],
        forceDockerBundling: false,
      },
      environment: {
        CONFIG_BUCKET: props.configBucketName,
        CONFIG_KEY: BOT_CONFIG_S3_KEY,
        SECRET_PREFIX: props.secretPrefix,
        AUTHENTIK_URL: props.authentikUrl,
        AUTHENTIK_TOKEN_SECRET_ARN: props.authentikTokenSecretArn,
        AUTHENTIK_GROUP_PREFIX: props.groupPrefix,
        KMS_KEY_ARN: props.kmsKey.keyArn,
      },
    });

    const passwordSecrets = stack.formatArn({
      service: 'secretsmanager',
      resource: 'secret',
      resourceName: `${props.secretPrefix}/password/*`,
      arnFormat: cdk.ArnFormat.COLON_RESOURCE_NAME,
    });

    this.function.addToRolePolicy(new iam.PolicyStatement({
      sid: 'ReadBotConfig',
      actions: ['s3:GetObject'],
      resources: [props.configObjectArn],
    }));
    this.function.addToRolePolicy(new iam.PolicyStatement({
      sid: 'ReadAuthentikToken',
      actions: ['secretsmanager:GetSecretValue'],
      resources: [props.authentikTokenSecretArn],
    }));
    this.function.addToRolePolicy(new iam.PolicyStatement({
      sid: 'WriteBotPasswords',
      actions: [
        'secretsmanager:CreateSecret',
        'secretsmanager:GetSecretValue',
        'secretsmanager:DescribeSecret',
        'secretsmanager:TagResource',
      ],
      resources: [passwordSecrets],
    }));
    this.function.addToRolePolicy(new iam.PolicyStatement({
      sid: 'UseSecretsKey',
      actions: ['kms:Decrypt', 'kms:GenerateDataKey', 'kms:DescribeKey'],
      resources: [props.kmsKey.keyArn],
    }));

    const provider = new cr.Provider(this, 'Provider', {
      onEventHandler: this.function,
      logGroup: new logs.LogGroup(this, 'ProviderLogGroup', {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
    });

    this.resource = new cdk.CustomResource(this, 'Resource', {
      serviceToken: provider.serviceToken,
      properties: {
        // The config is a file in S3, outside the template. A new revision runs the provisioner again.
        Revision: props.revision,
        ConfigBucket: props.configBucketName,
        ConfigKey: BOT_CONFIG_S3_KEY,
      },
    });
  }
}
