export const METRICS_NAMESPACE = 'TAK/AiInfra';
export const METRICS_INTERVAL_MS = 60_000;

export interface BotStatus {
  name: string;
  ready: boolean;
}

function line(now: Date, dimensions: string[], metrics: Record<string, number>, values: Record<string, string>): string {
  return JSON.stringify({
    _aws: {
      Timestamp: now.getTime(),
      CloudWatchMetrics: [
        {
          Namespace: METRICS_NAMESPACE,
          Dimensions: [dimensions],
          Metrics: Object.keys(metrics).map((Name) => ({ Name, Unit: 'Count' })),
        },
      ],
    },
    ...values,
    ...metrics,
  });
}

/**
 * Embedded Metric Format lines: `BotsNotReady` over all enabled bots (dimension Environment),
 * then per bot `BotsNotReady` and `BotReady` as 0 or 1 (dimensions Environment and Bot).
 */
export function emfLines(environment: string, bots: BotStatus[], now: Date = new Date()): string[] {
  const notReady = bots.filter((bot) => !bot.ready).length;
  return [
    line(now, ['Environment'], { BotsNotReady: notReady }, { Environment: environment }),
    ...bots.map((bot) =>
      line(now, ['Environment', 'Bot'], { BotsNotReady: bot.ready ? 0 : 1, BotReady: bot.ready ? 1 : 0 }, { Environment: environment, Bot: bot.name }),
    ),
  ];
}

export interface MetricsReporterOptions {
  environment: string;
  status: () => BotStatus[];
  write?: (line: string) => void;
  intervalMs?: number;
  now?: () => Date;
}

/** Writes metric lines once a minute and again on every state change */
export class MetricsReporter {
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly options: MetricsReporterOptions) {}

  start(): void {
    this.report();
    this.timer = setInterval(() => this.report(), this.options.intervalMs ?? METRICS_INTERVAL_MS);
  }

  /** Call on every readiness change */
  report(): void {
    const write = this.options.write ?? ((text: string) => process.stdout.write(`${text}\n`));
    for (const text of emfLines(this.options.environment, this.options.status(), this.options.now?.())) write(text);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
