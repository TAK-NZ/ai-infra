import { agentRuntimeId, type ResolvedConfig } from './load.js';

export interface AllowList {
  region: string;
  agentIds: string[];
  /** Runtime ids (`relay_Demo-AbCdEfGhIj`) of bedrock.agentRuntimeIds */
  agentRuntimeIds?: string[];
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
    if (bot.agentId !== undefined && bot.agentType === 'classic' && !allow.agentIds.includes(bot.agentId)) {
      violations.push(`${at}.agentId: "${bot.agentId}" is not in the allow-list (bedrock.agentIds)`);
    }
    if (bot.agentType === 'agentcore' && bot.agentRuntimeArn !== undefined && !(allow.agentRuntimeIds ?? []).includes(agentRuntimeId(bot.agentRuntimeArn))) {
      violations.push(`${at}.agentRuntimeArn: runtime "${agentRuntimeId(bot.agentRuntimeArn)}" is not in the allow-list (bedrock.agentRuntimeIds)`);
    }
    for (const id of bot.allKnowledgeBaseIds) {
      if (!allow.knowledgeBaseIds.includes(id)) {
        violations.push(`${at}.knowledgeBaseIds: "${id}" is not in the allow-list (bedrock.knowledgeBaseIds)`);
      }
    }
  });
  return violations;
}
