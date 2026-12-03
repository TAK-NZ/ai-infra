#!/usr/bin/env node
import 'source-map-support/register';
import * as cdk from 'aws-cdk-lib';
import { AiInfraStack } from '../lib/ai-infra-stack';
import { AiInfraBedrockStack } from '../lib/ai-infra-bedrock-stack';
import { bedrockStackId, resolveBedrockStackPlan } from '../lib/utils/bedrock-stack';
import { applyContextOverrides } from '../lib/utils/context-overrides';
import { DEFAULT_AWS_REGION } from '../lib/utils/constants';
import { generateStandardTags } from '../lib/utils/tag-helpers';

const app = new cdk.App();

// Get environment from context (defaults to dev-test)
const envName = app.node.tryGetContext('envType') || 'dev-test';

// Get the environment configuration from context
const envConfig = app.node.tryGetContext(envName);

const defaults = {
  project: app.node.tryGetContext('tak-project') || app.node.tryGetContext('tak-defaults')?.project,
  component: app.node.tryGetContext('tak-component') || app.node.tryGetContext('tak-defaults')?.component,
  region: app.node.tryGetContext('tak-region') || app.node.tryGetContext('tak-defaults')?.region
};

if (!envConfig) {
  throw new Error(`
❌ Environment configuration for '${envName}' not found in cdk.json

Usage:
  npx cdk deploy --context envType=dev-test
  npx cdk deploy --context envType=prod

Expected cdk.json structure:
{
  "context": {
    "dev-test": { ... },
    "prod": { ... }
  }
}
  `);
}

// Apply context overrides for command-line parameter support
const finalEnvConfig = applyContextOverrides(app, envConfig);

// The TAK region: where the bot stack is deployed
const takRegion = process.env.CDK_DEFAULT_REGION || defaults?.region || DEFAULT_AWS_REGION;

// Create stack name
const stackName = `TAK-${finalEnvConfig.stackName}-AiInfra`;

new AiInfraStack(app, stackName, {
  environment: envName as 'prod' | 'dev-test',
  envConfig: finalEnvConfig,
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: takRegion,
  },
  tags: generateStandardTags(finalEnvConfig, envName as 'prod' | 'dev-test', defaults)
});

// The Bedrock stack lives in bedrock.region and exists only when it differs from the TAK region
const bedrockPlan = resolveBedrockStackPlan(finalEnvConfig, takRegion);
if (bedrockPlan.create) {
  new AiInfraBedrockStack(app, bedrockStackId(finalEnvConfig.stackName), {
    environment: envName as 'prod' | 'dev-test',
    envConfig: finalEnvConfig,
    env: {
      account: process.env.CDK_DEFAULT_ACCOUNT,
      region: bedrockPlan.region,
    },
    tags: generateStandardTags(finalEnvConfig, envName as 'prod' | 'dev-test', {
      ...defaults,
      component: `${defaults?.component || 'AiInfra'}Bedrock`,
    })
  });
} else if (finalEnvConfig.bedrockStack?.enabled === true) {
  console.warn(`Not creating ${bedrockStackId(finalEnvConfig.stackName)}: ${bedrockPlan.reason}`);
}
