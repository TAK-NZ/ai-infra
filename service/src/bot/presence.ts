import { buildPresence, type BotIdentity } from '../tak/cot.js';

export const PRESENCE_INITIAL_DELAY_MS = 1_000;
export const PRESENCE_INTERVAL_MS = 8_000;

export interface PresenceOptions {
  bot: BotIdentity;
  send: (xml: string) => boolean;
  /** Presence is only sent while this returns true */
  isReady: () => boolean;
  initialDelayMs?: number;
  intervalMs?: number;
  now?: () => Date;
}

/** Sends the bot's presence beacon 1 s after start and then every 8 s, only while ready */
export class PresenceBroadcaster {
  private initial: NodeJS.Timeout | undefined;
  private interval: NodeJS.Timeout | undefined;

  constructor(private readonly options: PresenceOptions) {}

  start(): void {
    if (this.initial || this.interval) return;
    this.initial = setTimeout(() => {
      this.initial = undefined;
      this.tick();
      this.interval = setInterval(() => this.tick(), this.options.intervalMs ?? PRESENCE_INTERVAL_MS);
    }, this.options.initialDelayMs ?? PRESENCE_INITIAL_DELAY_MS);
  }

  stop(): void {
    if (this.initial) clearTimeout(this.initial);
    if (this.interval) clearInterval(this.interval);
    this.initial = undefined;
    this.interval = undefined;
  }

  private tick(): void {
    if (!this.options.isReady()) return;
    this.options.send(buildPresence(this.options.bot, this.options.now?.()));
  }
}
