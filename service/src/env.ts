import { parseLogLevel, type LogLevel } from './log.js';

export interface RuntimeEnvironment {
  configBucket: string;
  configKey: string;
  secretPrefix: string;
  takHost: string;
  cotPort: number;
  enrollPort: number;
  apiPort: number;
  tlsServerName: string | undefined;
  kmsKeyArn: string | undefined;
  environmentName: string;
  logLevel: LogLevel;
  heartbeatFile: string;
}

export const DEFAULT_HEARTBEAT_FILE = '/tmp/ai-infra-heartbeat';

function port(value: string | undefined, fallback: number, name: string, problems: string[]): number {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) problems.push(`${name} must be a port number`);
  return parsed;
}

/** Read the container settings. Throws one error naming every missing or invalid variable. */
export function readEnvironment(env: NodeJS.ProcessEnv): RuntimeEnvironment {
  const problems: string[] = [];
  const required = (name: string): string => {
    const value = env[name];
    if (value === undefined || value === '') problems.push(`${name} is required`);
    return value ?? '';
  };
  const result: RuntimeEnvironment = {
    configBucket: required('CONFIG_BUCKET'),
    configKey: required('CONFIG_KEY'),
    secretPrefix: required('SECRET_PREFIX'),
    takHost: required('TAK_HOST'),
    cotPort: port(env.TAK_COT_PORT, 8089, 'TAK_COT_PORT', problems),
    enrollPort: port(env.TAK_ENROLL_PORT, 8446, 'TAK_ENROLL_PORT', problems),
    apiPort: port(env.TAK_API_PORT, 8443, 'TAK_API_PORT', problems),
    tlsServerName: env.TAK_TLS_SERVER_NAME || undefined,
    kmsKeyArn: env.KMS_KEY_ARN || undefined,
    environmentName: required('ENVIRONMENT_NAME'),
    logLevel: parseLogLevel(env.LOG_LEVEL),
    heartbeatFile: env.HEARTBEAT_FILE || DEFAULT_HEARTBEAT_FILE,
  };
  if (problems.length > 0) throw new Error(`Invalid environment:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  return result;
}
