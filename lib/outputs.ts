/**
 * Stack outputs registration following TAK.NZ pattern
 */
import * as cdk from 'aws-cdk-lib';
import { BOT_CONFIG_S3_KEY } from './utils/constants';

export interface OutputsConfig {
  stack: cdk.Stack;
  stackName: string;
  botServiceArn: string;
  botLogGroupName: string;
  botSecretPrefix: string;
  /** s3:// URI of the bot config file */
  configObjectUri: string;
  /** Only set when the provisioner is enabled */
  provisionerFunctionArn?: string;
}

export function registerOutputs(config: OutputsConfig): void {
  const { stack, stackName } = config;


  // S3 key (inside the BaseInfra config bucket) the bot service reads its config from
  new cdk.CfnOutput(stack, 'BotConfigKeyOutput', {
    value: BOT_CONFIG_S3_KEY,
    description: 'S3 key of the bot config file in the BaseInfra config bucket',
    exportName: `${stackName}-BotConfigKey`,
  });

  new cdk.CfnOutput(stack, 'BotServiceArn', {
    value: config.botServiceArn,
    description: 'ARN of the bot ECS service',
    exportName: `${stackName}-BotServiceArn`,
  });

  new cdk.CfnOutput(stack, 'BotLogGroupName', {
    value: config.botLogGroupName,
    description: 'CloudWatch log group of the bot service',
    exportName: `${stackName}-BotLogGroupName`,
  });

  new cdk.CfnOutput(stack, 'BotSecretPrefix', {
    value: config.botSecretPrefix,
    description: 'Secrets Manager name prefix of the bot passwords and certificates',
    exportName: `${stackName}-BotSecretPrefix`,
  });

  new cdk.CfnOutput(stack, 'ConfigObjectUri', {
    value: config.configObjectUri,
    description: 'S3 location of the bot config file',
    exportName: `${stackName}-ConfigObjectUri`,
  });

  if (config.provisionerFunctionArn) {
    new cdk.CfnOutput(stack, 'ProvisionerFunctionArn', {
      value: config.provisionerFunctionArn,
      description: 'ARN of the Lambda function that provisions the bot accounts in Authentik',
      exportName: `${stackName}-ProvisionerFunctionArn`,
    });
  }
}
