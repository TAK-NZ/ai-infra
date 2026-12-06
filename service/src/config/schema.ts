import { Type, type Static } from '@sinclair/typebox';

const nonEmptyString = Type.String({ minLength: 1 });


/** `arn:aws:bedrock-agentcore:<region>:<account>:runtime/<runtime id>` */
export const AGENT_RUNTIME_ARN_PATTERN = '^arn:aws[a-z-]*:bedrock-agentcore:[a-z0-9-]+:[0-9]{12}:runtime/[A-Za-z0-9_-]+$';
/** The only agent type. `agentType` is still accepted in a file, for files written while Bedrock Agents Classic existed. */
export const AGENT_TYPES = ['agentcore'] as const;
export type AgentType = (typeof AGENT_TYPES)[number];
/** Authentik service account name. The `etl-` prefix is reserved for ETL accounts. */
export const SERVICE_ACCOUNT_PATTERN = '^(?!etl-)[a-z0-9]+(-[a-z0-9]+)*$';

/**
 * One bot. The flat keys keep the legacy TAK-GPT plugin names so an existing
 * file converts by adding the new keys. `modelType` and `modelName` are gone:
 * the bot only talks to an AgentCore Runtime. The agent and its knowledge bases are set in the Bedrock stack,
 * so a file has no agent id, alias or knowledge base keys.
 */
export const BotConfigSchema = Type.Object(
  {
    botName: nonEmptyString,
    /** Name shown in TAK and matched in chat. Defaults to botName. */
    callsign: Type.Optional(nonEmptyString),
    /** Unset means off */
    enabled: Type.Optional(Type.Boolean()),
    latitude: Type.Number({ minimum: -90, maximum: 90 }),
    longitude: Type.Number({ minimum: -180, maximum: 180 }),
    groups: Type.Array(nonEmptyString, { minItems: 1 }),
    groupName: nonEmptyString,
    role: nonEmptyString,
    cotType: nonEmptyString,
    region: nonEmptyString,
    /** Accepted for files written before Bedrock Agents Classic was retired. It has no effect: the agent is always AgentCore. */
    agentType: Type.Optional(Type.Literal('agentcore')),
    /** The runtime that answers, in the region of the bot: the `BedrockAgentRuntimeArn` output of the Bedrock stack */
    agentRuntimeArn: Type.String({ pattern: AGENT_RUNTIME_ARN_PATTERN }),
    serviceAccount: Type.String({ pattern: SERVICE_ACCOUNT_PATTERN }),
    passwordSecretName: Type.Optional(nonEmptyString),
    certSecretName: Type.Optional(nonEmptyString),
  },
  { additionalProperties: false },
);

/** Every limit is off when unset */
export const LimitsConfigSchema = Type.Object(
  {
    perSenderPerMinute: Type.Optional(Type.Integer({ minimum: 1 })),
    maxAgentCallsPerMinute: Type.Optional(Type.Integer({ minimum: 1 })),
    maxAgentCallsPerDay: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  { additionalProperties: false },
);

export const AiInfraConfigSchema = Type.Object(
  {
    version: Type.Optional(Type.Literal(1)),
    limits: Type.Optional(LimitsConfigSchema),
    bots: Type.Array(BotConfigSchema, { minItems: 1 }),
  },
  { additionalProperties: false },
);

export type BotConfig = Static<typeof BotConfigSchema>;
export type LimitsConfig = Static<typeof LimitsConfigSchema>;
export type AiInfraConfig = Static<typeof AiInfraConfigSchema>;
