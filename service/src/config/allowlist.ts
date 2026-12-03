import type { ResolvedConfig } from './load.js';

export interface AllowList {
  region: string;
  agentIds: string[];
  knowledgeBaseIds: string[];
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
    if (!allow.agentIds.includes(bot.agentId)) {
      violations.push(`${at}.agentId: "${bot.agentId}" is not in the allow-list (bedrock.agentIds)`);
    }
    for (const id of bot.allKnowledgeBaseIds) {
      if (!allow.knowledgeBaseIds.includes(id)) {
        violations.push(`${at}.knowledgeBaseIds: "${id}" is not in the allow-list (bedrock.knowledgeBaseIds)`);
      }
    }
  });
  return violations;
}
