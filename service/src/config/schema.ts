import { Type, type Static } from '@sinclair/typebox';

const nonEmptyString = Type.String({ minLength: 1 });

/** Bedrock agent and knowledge base ids are 10 upper-case letters or digits */
export const BEDROCK_ID_PATTERN = '^[A-Z0-9]{10}$';

/** Authentik service account name. The `etl-` prefix is reserved for ETL accounts. */
export const SERVICE_ACCOUNT_PATTERN = '^(?!etl-)[a-z0-9]+(-[a-z0-9]+)*$';

/**
 * One bot. The flat keys keep the legacy TAK-GPT plugin names so an existing
 * file converts by adding the new keys. `modelType` and `modelName` are gone:
 * the bot only talks to Bedrock agents.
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
    agentId: Type.String({ pattern: BEDROCK_ID_PATTERN }),
    agentAliasId: nonEmptyString,
    /** At most one of knowledgeBaseId and knowledgeBaseIds */
    knowledgeBaseId: Type.Optional(Type.String({ pattern: BEDROCK_ID_PATTERN })),
    knowledgeBaseIds: Type.Optional(Type.Array(Type.String({ pattern: BEDROCK_ID_PATTERN }), { minItems: 1 })),
    knowledgeBaseResults: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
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
