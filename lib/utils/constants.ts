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
