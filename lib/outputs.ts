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
  /** SNS topic the BotsNotReady alarm notifies */
  alarmTopicArn: string;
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

  new cdk.CfnOutput(stack, 'BotAlarmTopicArn', {
    value: config.alarmTopicArn,
    description: 'SNS topic the BotsNotReady alarm notifies',
    exportName: `${stackName}-BotAlarmTopicArn`,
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

export interface BedrockKnowledgeBaseOutput {
  /** Knowledge base name from bedrockStack.knowledgeBases */
  name: string;
  /** Output name part from knowledgeBaseOutputSuffix, for example NemaCdem */
  outputSuffix: string;
  knowledgeBaseId: string;
  dataSourceId: string;
}

export interface BedrockOutputsConfig {
  stack: cdk.Stack;
  /** Stack name, TAK-<stackName>-AiInfraBedrock. Export names are `${stackId}-<Name>`. */
  stackId: string;
  region: string;
  documentsBucketName: string;
  kmsKeyArn: string;
  geoJsonLambdaArn: string;
  arcGisLambdaArn: string;
  arcGisSecretArn: string;
  cloudTakLambdaArn: string;
  cloudTakSecretArn: string;
  knowledgeBases: BedrockKnowledgeBaseOutput[];
  /** Set when bedrockStack.agentRuntime is enabled */
  agentRuntime?: { arn: string; id: string };
}

export function registerBedrockOutputs(config: BedrockOutputsConfig): void {
  const { stack, stackId } = config;
  const output = (name: string, value: string, description: string): void => {
    new cdk.CfnOutput(stack, name, { value, description, exportName: `${stackId}-${name}` });
  };

  output(
    'BedrockRegion',
    config.region,
    'Region of the Bedrock resources: set cdk.json bedrock.region and the bots.yaml region of each bot'
  );
  output(
    'BedrockDocumentsBucketName',
    config.documentsBucketName,
    'Documents bucket of the knowledge bases (source documents under bedrock-kb/<name>/)'
  );
  output('BedrockKmsKeyArn', config.kmsKeyArn, 'KMS key of the documents bucket and the ArcGIS and CloudTAK secrets');
  output('BedrockGeoJsonLambdaArn', config.geoJsonLambdaArn, 'Bedrock Agent GeoJSON query Lambda ARN');
  output('BedrockArcGisLambdaArn', config.arcGisLambdaArn, 'Bedrock Agent ArcGIS geocode Lambda ARN');
  output(
    'BedrockArcGisSecretArn',
    config.arcGisSecretArn,
    'ArcGIS credentials secret ARN (created with placeholder values: set the real clientId and clientSecret after the first deploy)'
  );

  output('BedrockCloudTakLambdaArn', config.cloudTakLambdaArn, 'Bedrock Agent CloudTAK broadcast feeds Lambda ARN');
  output(
    'BedrockCloudTakSecretArn',
    config.cloudTakSecretArn,
    'CloudTAK URL and API token secret ARN (created with placeholder values: set the real url and token after the first deploy)'
  );
  if (config.agentRuntime) {
    output(
      'BedrockAgentRuntimeArn',
      config.agentRuntime.arn,
      'AgentCore Runtime of the RELAY agent: set agentRuntimeArn in bots.yaml and add it to the allow-list'
    );
    output('BedrockAgentRuntimeId', config.agentRuntime.id, 'AgentCore Runtime id of the RELAY agent');
  }

  for (const kb of config.knowledgeBases) {
    output(
      `BedrockKb${kb.outputSuffix}Id`,
      kb.knowledgeBaseId,
      `Bedrock knowledge base ID for ${kb.name} (S3 Vectors). The AgentCore Runtime of the stack searches it`
    );
    output(
      `BedrockKb${kb.outputSuffix}DataSourceId`,
      kb.dataSourceId,
      `Bedrock knowledge base data source ID for ${kb.name}`
    );
  }
}
