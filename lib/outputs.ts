/**
 * Stack outputs registration following TAK.NZ pattern
 */
import * as cdk from 'aws-cdk-lib';
import { BOT_CONFIG_S3_KEY } from './utils/constants';

export interface OutputsConfig {
  stack: cdk.Stack;
  stackName: string;
}

export function registerOutputs(config: OutputsConfig): void {
  const { stack, stackName } = config;

  // S3 key (inside the BaseInfra config bucket) the bot service reads its config from
  new cdk.CfnOutput(stack, 'BotConfigKeyOutput', {
    value: BOT_CONFIG_S3_KEY,
    description: 'S3 key of the bot config file in the BaseInfra config bucket',
    exportName: `${stackName}-BotConfigKey`,
  });
}
