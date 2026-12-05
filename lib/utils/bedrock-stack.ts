/**
 * Helpers for the AiInfraBedrock stack: its name, whether bin/cdk.ts creates it, and output names.
 */
import { ContextEnvironmentConfig } from '../stack-config';

export interface BedrockStackPlan {
  create: boolean;
  /** Region of the Bedrock stack, set when the stack is created */
  region?: string;
  /** Why the stack is created or not */
  reason: string;
}

/** CloudFormation stack name of the Bedrock stack */
export function bedrockStackId(stackName: string): string {
  return `TAK-${stackName}-AiInfraBedrock`;
}

/**
 * Decide whether the Bedrock stack is created. It needs bedrockStack.enabled set to true and a
 * bedrock.region that differs from the TAK region, because the same-region layout keeps the
 * Bedrock resources in TakInfra.
 */
export function resolveBedrockStackPlan(envConfig: ContextEnvironmentConfig, takRegion: string): BedrockStackPlan {
  if (envConfig.bedrockStack?.enabled !== true) {
    return { create: false, reason: 'bedrockStack.enabled is not true' };
  }
  const bedrockRegion = envConfig.bedrock?.region;
  if (!bedrockRegion) {
    return { create: false, reason: 'bedrock.region is not set' };
  }
  if (bedrockRegion === takRegion) {
    return {
      create: false,
      reason: `bedrock.region ${bedrockRegion} is the TAK region, so the Bedrock resources stay in the TAK stack`,
    };
  }
  return { create: true, region: bedrockRegion, reason: `bedrock.region ${bedrockRegion} differs from the TAK region ${takRegion}` };
}

/**
 * CloudFormation output suffix for a knowledge base name: `nema-cdem` becomes `NemaCdem`.
 * scripts/bedrock/setup-bedrock-agent.py builds the same key when it looks the ID up.
 */
export function knowledgeBaseOutputSuffix(name: string): string {
  return name
    .split(/[^a-zA-Z0-9]+/)
    .filter(part => part.length > 0)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join('');
}
