import { agentRuntimeId, type ResolvedConfig } from './load.js';

export interface AllowList {
  region: string;
  /** Runtime ids (`relay_Demo-AbCdEfGhIj`, or `relay_Demo-*` for every runtime of that name) of bedrock.agentRuntimeIds */
  agentRuntimeIds?: string[];
}

/** An allow-list entry is an exact runtime id, or a name followed by `-*`, which matches any id with that name */
export function runtimeIdAllowed(allowed: string[], id: string): boolean {
  return allowed.some((entry) => (entry.endsWith('-*') ? id.startsWith(entry.slice(0, -1)) && id.length > entry.length - 1 : entry === id));
}

/**
 * Check every bot, enabled or not, against the Bedrock allow-list from cdk.json.
 * The allow-list is what the task role's IAM policy grants, so a bot outside it
 * would fail at run time with access denied.
 */
export function checkAllowList(config: ResolvedConfig, allow: AllowList): string[] {
  const violations: string[] = [];
  config.bots.forEach((bot, index) => {
    const at = `bots[${index}]`;
    if (bot.region !== allow.region) {
      violations.push(`${at}.region: "${bot.region}" is not the allow-list region "${allow.region}"`);
    }
    if (!runtimeIdAllowed(allow.agentRuntimeIds ?? [], agentRuntimeId(bot.agentRuntimeArn))) {
      violations.push(`${at}.agentRuntimeArn: runtime "${agentRuntimeId(bot.agentRuntimeArn)}" is not in the allow-list (bedrock.agentRuntimeIds)`);
    }
  });
  return violations;
}
