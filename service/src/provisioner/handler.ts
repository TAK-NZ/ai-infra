import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { ConfigError, S3ConfigSource, loadConfigFromS3, type ConfigSource } from '../config/load.js';
import { FetchAuthentikClient, type AuthentikClient } from './authentik-client.js';
import { DEFAULT_GROUP_PREFIX, ProvisionError, provision, type BotSummary } from './provision.js';
import { SecretsManagerSecretStore, type SecretStore } from './secret-store.js';

export const PHYSICAL_RESOURCE_ID = 'ai-infra-bot-provisioner';

/** The parts of a CloudFormation custom resource event the handler reads */
export interface ProvisionerEvent {
  RequestType: 'Create' | 'Update' | 'Delete';
  PhysicalResourceId?: string;
}

export interface ProvisionerResult {
  PhysicalResourceId: string;
  Data?: { summary: string };
}

/**
 * CloudFormation rejects a custom resource response above 4096 bytes. Keep the response to counts per bot
 * (the group names are in the Lambda log) and drop to totals if even that grows too large.
 */
export const MAX_SUMMARY_BYTES = 2500;

export function responseSummary(summaries: BotSummary[]): string {
  const perBot = JSON.stringify(
    summaries.map((s) => ({
      botName: s.botName,
      created: s.created,
      passwordSet: s.passwordSet,
      added: s.added.length,
      alreadyMember: s.alreadyMember.length,
      missingGroups: s.missingGroups.length,
      ...(s.error === undefined ? {} : { error: s.error.slice(0, 120) }),
    })),
  );
  if (Buffer.byteLength(perBot) <= MAX_SUMMARY_BYTES) return perBot;
  return JSON.stringify({
    bots: summaries.length,
    created: summaries.filter((s) => s.created).length,
    passwordsSet: summaries.filter((s) => s.passwordSet).length,
    added: summaries.reduce((n, s) => n + s.added.length, 0),
    alreadyMember: summaries.reduce((n, s) => n + s.alreadyMember.length, 0),
    missingGroups: summaries.reduce((n, s) => n + s.missingGroups.length, 0),
    note: 'Per-bot detail is in the provisioner log',
  });
}

/** Everything that touches AWS or Authentik, replaceable in tests */
export interface HandlerDeps {
  env: NodeJS.ProcessEnv;
  configSource: ConfigSource;
  secrets: SecretStore;
  /** Reads the Authentik token secret */
  readToken: (secretArn: string) => Promise<string>;
  createAuthentik: (url: string, token: string) => AuthentikClient;
  log: (message: string, fields?: Record<string, unknown>) => void;
}

function requireEnv(env: NodeJS.ProcessEnv, names: string[]): Record<string, string> {
  const missing = names.filter((name) => !env[name]);
  if (missing.length > 0) throw new Error(`Missing environment variables: ${missing.join(', ')}`);
  return Object.fromEntries(names.map((name) => [name, env[name] as string]));
}

function defaultDeps(): HandlerDeps {
  const client = new SecretsManagerClient({});
  return {
    env: process.env,
    configSource: new S3ConfigSource(),
    secrets: new SecretsManagerSecretStore(client),
    readToken: async (secretArn) => {
      const response = await client.send(new GetSecretValueCommand({ SecretId: secretArn }));
      if (!response.SecretString) throw new Error('The Authentik token secret has no value');
      return response.SecretString.trim();
    },
    createAuthentik: (url, token) => new FetchAuthentikClient(url, token),
    log: (message, fields) => console.log(JSON.stringify({ message, ...fields })),
  };
}

/**
 * Custom resource logic (cr.Provider onEvent). Create and Update provision the bots from the S3 config.
 * Delete does nothing: accounts, secrets and memberships are never removed.
 * The Authentik token is read here and nowhere else.
 */
export async function handleEvent(event: ProvisionerEvent, deps: HandlerDeps): Promise<ProvisionerResult> {
  if (event.RequestType === 'Delete') {
    return { PhysicalResourceId: event.PhysicalResourceId ?? PHYSICAL_RESOURCE_ID };
  }

  const env = requireEnv(deps.env, [
    'CONFIG_BUCKET',
    'CONFIG_KEY',
    'SECRET_PREFIX',
    'AUTHENTIK_URL',
    'AUTHENTIK_TOKEN_SECRET_ARN',
  ]);
  const kmsKeyId = deps.env.KMS_KEY_ARN || undefined;
  const groupPrefix = deps.env.AUTHENTIK_GROUP_PREFIX ?? DEFAULT_GROUP_PREFIX;

  let config;
  try {
    config = await loadConfigFromS3(deps.configSource, env.CONFIG_BUCKET, env.CONFIG_KEY, { secretPrefix: env.SECRET_PREFIX });
  } catch (error) {
    if (error instanceof ConfigError) deps.log('Bot config is not valid', { violations: error.violations });
    throw error;
  }

  const token = await deps.readToken(env.AUTHENTIK_TOKEN_SECRET_ARN);
  const authentik = deps.createAuthentik(env.AUTHENTIK_URL, token);

  try {
    const summaries = await provision(config, { authentik, secrets: deps.secrets, kmsKeyId, groupPrefix, log: deps.log });
    deps.log('Provisioning finished', { summaries });
    return { PhysicalResourceId: PHYSICAL_RESOURCE_ID, Data: { summary: responseSummary(summaries) } };
  } catch (error) {
    if (error instanceof ProvisionError) deps.log('Provisioning finished with errors', { summaries: error.summaries });
    throw error;
  }
}

/**
 * Builds the Lambda entry point. The Lambda runtime calls it as (event, context), so the second argument
 * must never be read as dependencies: the dependencies come from the factory only.
 */
export function createOnEvent(createDeps: () => HandlerDeps): (event: ProvisionerEvent) => Promise<ProvisionerResult> {
  return (event) => handleEvent(event, createDeps());
}
/** Lambda entry point: handler `onEvent` */
export const onEvent = createOnEvent(defaultDeps);
