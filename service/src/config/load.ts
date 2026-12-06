import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Value } from '@sinclair/typebox/value';
import { parse as parseYaml } from 'yaml';
import { AiInfraConfigSchema, type AgentType, type AiInfraConfig, type BotConfig, type LimitsConfig } from './schema.js';

/** The group TAK Server puts a client in when it has none. Every anonymous client shares it. */
const ANON_GROUP = '__ANON__';
export interface ConfigEnv {
  /** Secrets Manager name prefix, e.g. `TAK-Demo-AiInfra/bots` */
  secretPrefix: string;
}

export interface ResolvedBot extends BotConfig {
  callsign: string;
  enabled: boolean;
  agentType: AgentType;
  passwordSecretName: string;
  certSecretName: string;
  /** knowledgeBaseId and knowledgeBaseIds merged into one list (empty when neither is set) */
  allKnowledgeBaseIds: string[];
}

export interface ResolvedConfig {
  version?: 1;
  limits?: LimitsConfig;
  bots: ResolvedBot[];
}

/** Thrown when a config file is not valid. `violations` lists every problem with its path. */
export class ConfigError extends Error {
  readonly violations: string[];

  constructor(violations: string[]) {
    super(`Invalid bot config:\n${violations.map((v) => `  - ${v}`).join('\n')}`);
    this.name = 'ConfigError';
    this.violations = violations;
  }
}

export interface ConfigSource {
  get(bucket: string, key: string): Promise<string>;
}

export class S3ConfigSource implements ConfigSource {
  private readonly client: S3Client;

  constructor(client: S3Client = new S3Client({})) {
    this.client = client;
  }

  async get(bucket: string, key: string): Promise<string> {
    const response = await this.client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!response.Body) {
      throw new Error(`s3://${bucket}/${key} has no body`);
    }
    return response.Body.transformToString('utf-8');
  }
}

/** Region of a runtime ARN: the fourth field */
export function agentRuntimeRegion(arn: string): string {
  return arn.split(':')[3] ?? '';
}
/** Runtime id of a runtime ARN: what follows `runtime/` */
export function agentRuntimeId(arn: string): string {
  return arn.split(':runtime/')[1] ?? '';
}
/** `/bots/0/botName` becomes `bots[0].botName` */
function formatPath(pointer: string): string {
  const parts = pointer.split('/').filter((p) => p.length > 0);
  if (parts.length === 0) return '(root)';
  return parts.reduce((acc, part) => (/^\d+$/.test(part) ? `${acc}[${part}]` : acc ? `${acc}.${part}` : part), '');
}

function schemaViolations(data: unknown): string[] {
  const violations: string[] = [];
  for (const error of Value.Errors(AiInfraConfigSchema, data)) {
    violations.push(`${formatPath(error.path)}: ${error.message}`);
  }
  return [...new Set(violations)];
}

function duplicateViolations(bots: BotConfig[], key: 'botName' | 'callsign' | 'serviceAccount'): string[] {
  const seen = new Map<string, number>();
  const violations: string[] = [];
  bots.forEach((bot, index) => {
    const value = key === 'callsign' ? (bot.callsign ?? bot.botName) : bot[key];
    const first = seen.get(value);
    if (first === undefined) seen.set(value, index);
    else violations.push(`bots[${index}].${key}: duplicates bots[${first}] ("${value}")`);
  });
  return violations;
}

/**
 * Parse and validate a bot config file and fill in defaults.
 * Throws ConfigError listing every violation with its path.
 */
export function parseConfig(yamlText: string, env: ConfigEnv): ResolvedConfig {
  let data: unknown;
  try {
    data = parseYaml(yamlText);
  } catch (error) {
    throw new ConfigError([`(root): not valid YAML: ${(error as Error).message}`]);
  }

  const violations = schemaViolations(data);
  if (violations.length > 0) throw new ConfigError(violations);

  const config = data as AiInfraConfig;
  const passwordPrefix = `${env.secretPrefix}/password/`;
  const certPrefix = `${env.secretPrefix}/cert/`;

  config.bots.forEach((bot, index) => {
    const at = `bots[${index}]`;
    if (bot.knowledgeBaseId !== undefined && bot.knowledgeBaseIds !== undefined) {
      violations.push(`${at}: set at most one of knowledgeBaseId and knowledgeBaseIds`);
    }
    const agentType = bot.agentType ?? 'classic';
    if (agentType === 'classic') {
      if (bot.agentId === undefined) violations.push(`${at}.agentId: required when agentType is classic`);
      if (bot.agentAliasId === undefined) violations.push(`${at}.agentAliasId: required when agentType is classic`);
    } else if (bot.agentRuntimeArn === undefined) {
      violations.push(`${at}.agentRuntimeArn: required when agentType is agentcore`);
    } else if (agentRuntimeRegion(bot.agentRuntimeArn) !== bot.region) {
      violations.push(`${at}.agentRuntimeArn: the region of the runtime (${agentRuntimeRegion(bot.agentRuntimeArn)}) is not the bot region "${bot.region}"`);
    }
    if (bot.groups.includes(ANON_GROUP)) {
      violations.push(`${at}.groups: "${ANON_GROUP}" is the shared anonymous group and cannot be a configured group`);
    }
    if (bot.passwordSecretName !== undefined && !bot.passwordSecretName.startsWith(passwordPrefix)) {
      violations.push(`${at}.passwordSecretName: must start with "${passwordPrefix}"`);
    }
    if (bot.certSecretName !== undefined && !bot.certSecretName.startsWith(certPrefix)) {
      violations.push(`${at}.certSecretName: must start with "${certPrefix}"`);
    }
  });
  violations.push(
    ...duplicateViolations(config.bots, 'botName'),
    ...duplicateViolations(config.bots, 'callsign'),
    ...duplicateViolations(config.bots, 'serviceAccount'),
  );
  if (violations.length > 0) throw new ConfigError(violations);

  return {
    ...(config.version !== undefined ? { version: config.version } : {}),
    ...(config.limits !== undefined ? { limits: config.limits } : {}),
    bots: config.bots.map((bot) => ({
      ...bot,
      callsign: bot.callsign ?? bot.botName,
      enabled: bot.enabled ?? false,
      agentType: bot.agentType ?? 'classic',
      passwordSecretName: bot.passwordSecretName ?? `${passwordPrefix}${bot.serviceAccount}`,
      certSecretName: bot.certSecretName ?? `${certPrefix}${bot.serviceAccount}`,
      allKnowledgeBaseIds: bot.knowledgeBaseIds ?? (bot.knowledgeBaseId !== undefined ? [bot.knowledgeBaseId] : []),
    })),
  };
}

export async function loadConfigFromS3(
  source: ConfigSource,
  bucket: string,
  key: string,
  env: ConfigEnv,
): Promise<ResolvedConfig> {
  return parseConfig(await source.get(bucket, key), env);
}
