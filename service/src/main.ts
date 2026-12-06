import { utimesSync, writeFileSync } from 'node:fs';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { AgentCoreAgentClient } from './agent/agentcore.js';
import type { AgentClient } from './agent/agent-client.js';
import { BedrockClassicAgentClient } from './agent/bedrock-classic.js';
import { BotSupervisor } from './bot/supervisor.js';
import { ConfigError, S3ConfigSource, loadConfigFromS3, type ResolvedBot } from './config/load.js';
import { readEnvironment } from './env.js';
import { createLogger } from './log.js';
import { MetricsReporter } from './metrics/emf.js';
import { SecretsManagerCertStore, SecretsManagerPasswordSource } from './tak/cert-store.js';

const HEARTBEAT_INTERVAL_MS = 10_000;

/** `parseConfig` has checked that the keys of the chosen agent type are set */
function agentClientFor(bot: ResolvedBot): AgentClient {
  if (bot.agentType === 'agentcore') {
    return new AgentCoreAgentClient({ region: bot.region, agentRuntimeArn: bot.agentRuntimeArn! });
  }
  return new BedrockClassicAgentClient({
    region: bot.region,
    agentId: bot.agentId!,
    ...(bot.agentAliasId !== undefined ? { agentAliasId: bot.agentAliasId } : {}),
    knowledgeBaseIds: bot.allKnowledgeBaseIds,
    knowledgeBaseResults: bot.knowledgeBaseResults,
  });
}

async function main(): Promise<void> {
  let env;
  try {
    env = readEnvironment(process.env);
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exit(1);
  }
  const log = createLogger(env.logLevel, { environment: env.environmentName });

  let config;
  try {
    config = await loadConfigFromS3(new S3ConfigSource(), env.configBucket, env.configKey, { secretPrefix: env.secretPrefix });
  } catch (error) {
    if (error instanceof ConfigError) log.error('Bot config is not valid', { violations: error.violations });
    else log.error('Bot config could not be loaded', { message: (error as Error).message, bucket: env.configBucket, key: env.configKey });
    process.exit(1);
  }

  const secrets = new SecretsManagerClient({});
  const supervisors: BotSupervisor[] = [];
  const metrics = new MetricsReporter({
    environment: env.environmentName,
    status: () => supervisors.map((s) => ({ name: s.name, ready: s.ready })),
  });

  for (const bot of config.bots.filter((b) => b.enabled)) {
    supervisors.push(
      new BotSupervisor({
        bot,
        limits: config.limits,
        tak: { host: env.takHost, cotPort: env.cotPort, enrollPort: env.enrollPort, apiPort: env.apiPort, tlsServerName: env.tlsServerName },
        store: new SecretsManagerCertStore(secrets, bot.certSecretName, env.kmsKeyArn),
        passwords: new SecretsManagerPasswordSource(secrets, bot.passwordSecretName),
        agent: agentClientFor(bot),
        log: log.child({ bot: bot.botName }),
        onReadyChange: () => metrics.report(),
      }),
    );
  }
  log.info('Starting', { enabledBots: supervisors.length, configuredBots: config.bots.length });
  for (const supervisor of supervisors) supervisor.start();
  metrics.start();

  writeFileSync(env.heartbeatFile, new Date().toISOString());
  const heartbeat = setInterval(() => {
    const now = new Date();
    try {
      utimesSync(env.heartbeatFile, now, now);
    } catch (error) {
      log.warn('Heartbeat write failed', { message: (error as Error).message });
    }
  }, HEARTBEAT_INTERVAL_MS);

  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    log.info('Stopping', { signal });
    clearInterval(heartbeat);
    await Promise.all(supervisors.map((s) => s.stop()));
    metrics.report();
    metrics.stop();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(1);
});
