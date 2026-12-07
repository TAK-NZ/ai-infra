/**
 * Constants for AiInfra infrastructure
 */
export const DEFAULT_AWS_REGION = 'ap-southeast-2';

/**
 * TAK Server ports the bot connects to.
 */
export const TAK_PORTS = {
  /** CoT streaming over mutual TLS */
  COT: 8089,
  /** Certificate enrollment */
  ENROLLMENT: 8446,
  /** Marti API (group list) */
  API: 8443,
} as const;

/**
 * CloudWatch alarm and metric settings.
 */
export const ALARM = {
  /** Namespace of the embedded metric format lines the bot writes */
  NAMESPACE: 'TAK/AiInfra',
} as const;

/** S3 key of the bot config file inside the BaseInfra config bucket */
export const BOT_CONFIG_S3_KEY = 'ai-infra/bots.yaml';

/**
 * Regions without Bedrock Agents or Knowledge Bases. Auckland (ap-southeast-6) does not list them,
 * and its Knowledge Bases API returns an internal server error.
 */
export const BEDROCK_KB_UNSUPPORTED_REGIONS: readonly string[] = ['ap-southeast-6'];

/**
 * Knowledge base names are also the S3 folder name under bedrock-kb/ and part of the
 * knowledge base and vector index names: 3 to 63 lower-case letters, digits and hyphens,
 * starting and ending with a letter or digit.
 */
export const KB_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

/** Name of the ArcGIS credentials secret when bedrockStack.arcgis.secretName is unset (the tak-infra name) */
export const DEFAULT_ARCGIS_SECRET_NAME = 'tak-arcgis-credentials';
/** Name of the CloudTAK URL and token secret when bedrockStack.cloudtak.secretName is unset */
export const DEFAULT_CLOUDTAK_SECRET_NAME = 'tak-cloudtak-feeds';

/** Inference profile of the RELAY agent (Claude Sonnet 5.5, Australia geography) */
export const DEFAULT_AGENT_MODEL_ID = 'au.anthropic.claude-sonnet-5-5';

/** Passages the knowledge base search of the agent returns */
export const DEFAULT_KNOWLEDGE_BASE_RESULTS = 8;

/** Idle time after which an AgentCore Runtime session is dropped */
export const AGENT_RUNTIME_IDLE_SECONDS = 1800;
