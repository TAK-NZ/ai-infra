/**
 * Validation utilities for AiInfra stack
 */
import { ContextEnvironmentConfig } from '../stack-config';
import { BEDROCK_KB_UNSUPPORTED_REGIONS, KB_NAME_PATTERN } from './constants';
import { knowledgeBaseOutputSuffix } from './bedrock-stack';

/** Valid Fargate memory (MiB) per CPU unit value */
const FARGATE_MEMORY_RANGES: Record<number, { min: number; max: number; step: number }> = {
  256: { min: 512, max: 2048, step: 512 },
  512: { min: 1024, max: 4096, step: 1024 },
  1024: { min: 2048, max: 8192, step: 1024 },
  2048: { min: 4096, max: 16384, step: 1024 },
  4096: { min: 8192, max: 30720, step: 1024 },
  8192: { min: 16384, max: 61440, step: 4096 },
  16384: { min: 32768, max: 122880, step: 8192 },
};

const BEDROCK_ID_PATTERN = /^[A-Z0-9]{10}$/;
/**
 * `relay_Demo-MqF77XD05K`: the runtime name, a dash and 10 letters or digits. AgentCore makes a new id whenever
 * a runtime is created again, so the id can also be `*`: `relay_Demo-*` allows every runtime of that name.
 */
const AGENT_RUNTIME_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,47}-([A-Za-z0-9]{10}|\*)$/;
const HOSTNAME_PATTERN = /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*$/;
const REGION_PATTERN = /^[a-z]{2}(-[a-z]+)+-\d+$/;
const SECRET_NAME_PATTERN = /^[A-Za-z0-9/_+=.@-]{1,512}$/;

/**
 * Validate environment type
 */
export function validateEnvType(environment: string): void {
  const validEnvironments = ['prod', 'dev-test'];
  if (!validEnvironments.includes(environment)) {
    throw new Error(`Invalid environment type: ${environment}. Must be one of: ${validEnvironments.join(', ')}`);
  }
}

/**
 * Validate stack name
 */
export function validateStackName(stackName: string): void {
  if (!stackName || stackName.trim().length === 0) {
    throw new Error('Stack name cannot be empty');
  }
  if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(stackName)) {
    throw new Error(`Invalid stack name: ${stackName}. Must start with letter and contain only letters, numbers, and hyphens`);
  }
}

/**
 * Validate the bot service configuration
 */
export function validateBotConfig(config: ContextEnvironmentConfig): void {
  const { taskCpu, taskMemory, desiredCount } = config.ecs;

  // The service holds one TAK connection per enabled bot in one task. A second
  // task would duplicate every connection and every answer.
  if (desiredCount !== 0 && desiredCount !== 1) {
    throw new Error(`ECS desired count must be 0 or 1, got ${desiredCount}`);
  }

  const range = FARGATE_MEMORY_RANGES[taskCpu];
  if (!range) {
    throw new Error(
      `Invalid Fargate task CPU: ${taskCpu}. Must be one of: ${Object.keys(FARGATE_MEMORY_RANGES).join(', ')}`
    );
  }
  if (taskMemory < range.min || taskMemory > range.max || (taskMemory - range.min) % range.step !== 0) {
    throw new Error(
      `Invalid Fargate task memory ${taskMemory} for CPU ${taskCpu}. ` +
      `Must be ${range.min} to ${range.max} MiB in steps of ${range.step}`
    );
  }

  if (config.ecr.imageRetentionCount <= 0) {
    throw new Error('ECR image retention count must be greater than 0');
  }

  const bedrock = config.bedrock;
  if (bedrock) {
    if (bedrock.region !== undefined && !REGION_PATTERN.test(bedrock.region)) {
      throw new Error(`Invalid bedrock.region: ${bedrock.region}`);
    }
    for (const id of bedrock.agentIds ?? []) {
      if (!BEDROCK_ID_PATTERN.test(id)) {
        throw new Error(`Invalid bedrock agent id: ${id}. Must match ${BEDROCK_ID_PATTERN.source}`);
      }
    }
    for (const id of bedrock.agentRuntimeIds ?? []) {
      if (!AGENT_RUNTIME_ID_PATTERN.test(id)) {
        throw new Error(`Invalid bedrock agent runtime id: ${id}. Must match ${AGENT_RUNTIME_ID_PATTERN.source}`);
      }
    }
    for (const id of bedrock.knowledgeBaseIds ?? []) {
      if (!BEDROCK_ID_PATTERN.test(id)) {
        throw new Error(`Invalid bedrock knowledge base id: ${id}. Must match ${BEDROCK_ID_PATTERN.source}`);
      }
    }
  }

  const { provisioner, monitoring, takServer } = config;
  if (provisioner?.authentikTokenSecretArn !== undefined && !/^arn:aws[a-z-]*:secretsmanager:/.test(provisioner.authentikTokenSecretArn)) {
    throw new Error(`Invalid provisioner.authentikTokenSecretArn: ${provisioner.authentikTokenSecretArn}`);
  }
  if (monitoring?.alarmTopicArn !== undefined && !/^arn:aws[a-z-]*:sns:/.test(monitoring.alarmTopicArn)) {
    throw new Error(`Invalid monitoring.alarmTopicArn: ${monitoring.alarmTopicArn}`);
  }
  if (monitoring?.alarmEmail !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(monitoring.alarmEmail)) {
    throw new Error(`Invalid monitoring.alarmEmail: ${monitoring.alarmEmail}`);
  }
  for (const [name, value] of [['takServer.hostOverride', takServer?.hostOverride], ['takServer.tlsServerName', takServer?.tlsServerName]] as const) {
    if (value !== undefined && !HOSTNAME_PATTERN.test(value)) {
      throw new Error(`Invalid ${name}: ${value}`);
    }
  }
}

/**
 * Validate the bedrockStack block. Runs whenever the block exists, enabled or not.
 */
export function validateBedrockStackConfig(config: ContextEnvironmentConfig): void {
  const block = config.bedrockStack;
  if (!block) return;

  const names = block.knowledgeBases ?? [];
  const seen = new Set<string>();
  const seenSuffixes = new Map<string, string>();
  for (const name of names) {
    if (!KB_NAME_PATTERN.test(name)) {
      throw new Error(
        `Invalid bedrockStack.knowledgeBases entry '${name}': use 3 to 63 lower-case letters, digits and hyphens, ` +
        'starting and ending with a letter or digit'
      );
    }
    if (seen.has(name)) {
      throw new Error(`Duplicate bedrockStack.knowledgeBases entry: ${name}`);
    }
    seen.add(name);
    const suffix = knowledgeBaseOutputSuffix(name);
    const other = seenSuffixes.get(suffix);
    if (other !== undefined) {
      throw new Error(
        `bedrockStack.knowledgeBases entries '${other}' and '${name}' give the same output name suffix '${suffix}'`
      );
    }
    seenSuffixes.set(suffix, name);
  }

  if (block.removalPolicy !== undefined && !['destroy', 'retain'].includes(block.removalPolicy.toLowerCase())) {
    throw new Error(`Invalid bedrockStack.removalPolicy: ${block.removalPolicy}. Must be destroy or retain`);
  }

  if (block.documentsBucket?.autoDeleteObjects === true) {
    const effective = (block.removalPolicy ?? config.general.removalPolicy).toLowerCase();
    if (effective !== 'destroy') {
      throw new Error('bedrockStack.documentsBucket.autoDeleteObjects needs a destroy removal policy');
    }
  }

  const nameSuffix = block.knowledgeBaseNameSuffix;
  if (nameSuffix !== undefined && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(nameSuffix)) {
    throw new Error(
      `Invalid bedrockStack.knowledgeBaseNameSuffix '${nameSuffix}': use lower-case letters, digits and single hyphens`
    );
  }
  if (nameSuffix !== undefined && nameSuffix.length > 20) {
    throw new Error(`bedrockStack.knowledgeBaseNameSuffix '${nameSuffix}' is longer than 20 characters`);
  }
  const runtime = block.agentRuntime;
  if (runtime?.modelId !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/.test(runtime.modelId)) {
    throw new Error(`Invalid bedrockStack.agentRuntime.modelId: ${runtime.modelId}`);
  }
  const results = runtime?.knowledgeBaseResults;
  if (results !== undefined && (!Number.isInteger(results) || results < 1 || results > 100)) {
    throw new Error(`Invalid bedrockStack.agentRuntime.knowledgeBaseResults: ${results}. Must be a whole number from 1 to 100`);
  }
  if (runtime?.enabled === true && names.length === 0) {
    throw new Error('bedrockStack.agentRuntime.enabled needs at least one entry in bedrockStack.knowledgeBases');
  }
  const secretName = block.arcgis?.secretName;
  if (secretName !== undefined && !SECRET_NAME_PATTERN.test(secretName)) {
    throw new Error(`Invalid bedrockStack.arcgis.secretName: ${secretName}`);
  }

  if (block.enabled === true) {
    const region = config.bedrock?.region;
    if (!region) {
      throw new Error('bedrockStack.enabled needs bedrock.region');
    }
    if (!REGION_PATTERN.test(region)) {
      throw new Error(`Invalid bedrock.region: ${region}`);
    }
    if (BEDROCK_KB_UNSUPPORTED_REGIONS.includes(region)) {
      throw new Error(
        `bedrock.region ${region} (Auckland) has no Bedrock Agents or Knowledge Bases. Use ap-southeast-2 (Sydney)`
      );
    }
  }
}
