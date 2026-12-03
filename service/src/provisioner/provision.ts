import type { ResolvedBot, ResolvedConfig } from '../config/load.js';
import type { AuthentikClient, AuthentikUser } from './authentik-client.js';
import { generatePassword, type SecretStore } from './secret-store.js';

/** Marker attribute on every account this provisioner creates. Accounts without it are never touched. */
export const MANAGED_BY_ATTRIBUTE = 'managed_by';
export const MANAGED_BY_VALUE = 'ai-infra';
export const BOT_ATTRIBUTE = 'ai_infra_bot';
export const PASSWORD_APPLIED_TAG = 'passwordApplied';

/**
 * Authentik group names carry this prefix. TAK Server strips it, so a TAK group `Teams - X` is the
 * Authentik group `tak_Teams - X`. The plain name gives read and write; `_READ` and `_WRITE` suffixes are not used.
 */
export const DEFAULT_GROUP_PREFIX = 'tak_';
export interface ProvisionDeps {
  authentik: AuthentikClient;
  /** Prefix of the Authentik group names. Defaults to DEFAULT_GROUP_PREFIX; an empty string means none. */
  groupPrefix?: string;
  secrets: SecretStore;
  /** KMS key id or ARN for new password secrets */
  kmsKeyId?: string;
  log?: (message: string, fields?: Record<string, unknown>) => void;
}

/** What happened for one bot. Carries no secret material. */
export interface BotSummary {
  botName: string;
  serviceAccount: string;
  created: boolean;
  passwordSet: boolean;
  added: string[];
  alreadyMember: string[];
  missingGroups: string[];
  error?: string;
}

/** Thrown after every bot was tried, when at least one failed. The summaries cover all bots. */
export class ProvisionError extends Error {
  readonly summaries: BotSummary[];
  constructor(summaries: BotSummary[]) {
    const failed = summaries.filter((s) => s.error !== undefined);
    super(`Provisioning failed for ${failed.map((s) => `${s.botName}: ${s.error}`).join('; ')}`);
    this.name = 'ProvisionError';
    this.summaries = summaries;
  }
}

async function ensureAccount(bot: ResolvedBot, deps: ProvisionDeps, summary: BotSummary): Promise<AuthentikUser> {
  const existing = await deps.authentik.findUser(bot.serviceAccount);
  if (existing === undefined) {
    const user = await deps.authentik.createServiceAccount(bot.serviceAccount, `AI bot ${bot.botName}`, {
      [MANAGED_BY_ATTRIBUTE]: MANAGED_BY_VALUE,
      [BOT_ATTRIBUTE]: bot.botName,
    });
    summary.created = true;
    return user;
  }
  if (existing.attributes[MANAGED_BY_ATTRIBUTE] !== MANAGED_BY_VALUE) {
    throw new Error(
      `takeover refused: account "${bot.serviceAccount}" exists and is not managed by ${MANAGED_BY_VALUE}`,
    );
  }
  return existing;
}

/**
 * Set the account password once. The secret is created first (passwordApplied=false), then the password is
 * set in Authentik, then the tag flips to true, so a crash between the steps resumes on the next run with the
 * same password. A secret that is already applied is never read, rotated or overwritten.
 */
async function ensurePassword(bot: ResolvedBot, user: AuthentikUser, deps: ProvisionDeps, summary: BotSummary): Promise<void> {
  const name = bot.passwordSecretName;
  let secret = await deps.secrets.get(name);
  if (secret === undefined) {
    const password = generatePassword();
    await deps.secrets.create(name, password, { [PASSWORD_APPLIED_TAG]: 'false' }, deps.kmsKeyId);
    secret = { value: password, tags: { [PASSWORD_APPLIED_TAG]: 'false' } };
  }
  // A freshly created account has no password yet, even if an earlier account used this secret
  const applied = secret.tags[PASSWORD_APPLIED_TAG] === 'true' && !summary.created;
  if (applied) return;
  await deps.authentik.setPassword(user.pk, secret.value);
  await deps.secrets.setTag(name, PASSWORD_APPLIED_TAG, 'true');
  summary.passwordSet = true;
}

/**
 * Add the account to each configured group it is not in yet. Never removes anything.
 * The configured name is the TAK group name; Authentik is asked for the prefixed name.
 */
async function ensureGroups(bot: ResolvedBot, user: AuthentikUser, deps: ProvisionDeps, summary: BotSummary): Promise<void> {
  const held = new Set(user.groups);
  const prefix = deps.groupPrefix ?? DEFAULT_GROUP_PREFIX;
  for (const name of bot.groups) {
    const group = await deps.authentik.findGroup(`${prefix}${name}`);
    if (group === undefined) {
      summary.missingGroups.push(name);
      deps.log?.('Group does not exist in Authentik', { bot: bot.botName, group: name, authentikGroup: `${prefix}${name}` });
      continue;
    }
    if (held.has(group.pk)) {
      summary.alreadyMember.push(name);
      continue;
    }
    await deps.authentik.addUserToGroup(group.pk, user.pk);
    summary.added.push(name);
  }
}

/**
 * Provision the service account, password secret and group memberships of every enabled bot.
 * Bots with enabled false are skipped. Every bot is tried; the run throws ProvisionError afterwards when any failed.
 */
export async function provision(config: ResolvedConfig, deps: ProvisionDeps): Promise<BotSummary[]> {
  const summaries: BotSummary[] = [];
  for (const bot of config.bots) {
    if (!bot.enabled) continue;
    const summary: BotSummary = {
      botName: bot.botName,
      serviceAccount: bot.serviceAccount,
      created: false,
      passwordSet: false,
      added: [],
      alreadyMember: [],
      missingGroups: [],
    };
    summaries.push(summary);
    try {
      const user = await ensureAccount(bot, deps, summary);
      await ensurePassword(bot, user, deps, summary);
      await ensureGroups(bot, user, deps, summary);
    } catch (error) {
      summary.error = (error as Error).message;
      deps.log?.('Provisioning failed for bot', { bot: bot.botName, error: summary.error });
    }
  }
  if (summaries.some((s) => s.error !== undefined)) throw new ProvisionError(summaries);
  return summaries;
}
