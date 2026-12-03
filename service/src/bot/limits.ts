import type { LimitsConfig } from '../config/schema.js';

export const RATE_LIMIT_REPLY = 'Too many messages. Please wait a minute before sending another.';
export const DAILY_CAP_REPLY = 'This bot has reached its daily limit. Please try again tomorrow.';

export type LimitDecision = { allowed: true } | { allowed: false; reply: string; notify: boolean };

const MINUTE_MS = 60_000;

/**
 * Per-sender sliding window and per-bot UTC-day call budget. Each limit is off when its
 * setting is unset. A refused message gets at most one short reply per window (rate limit)
 * or per day (budget) and never reaches the agent. The budget counts accepted messages.
 */
export class Limits {
  private readonly windows = new Map<string, number[]>();
  private readonly rateNotified = new Map<string, number>();
  private day = '';
  private dayCount = 0;
  private readonly dayNotified = new Set<string>();

  constructor(
    private readonly config: LimitsConfig | undefined,
    private readonly now: () => Date = () => new Date(),
  ) {}

  check(senderUid: string): LimitDecision {
    const nowMs = this.now().getTime();
    const perMinute = this.config?.perSenderPerMinute;
    const perDay = this.config?.maxAgentCallsPerDay;

    const today = new Date(nowMs).toISOString().slice(0, 10);
    if (today !== this.day) {
      this.day = today;
      this.dayCount = 0;
      this.dayNotified.clear();
    }

    let window: number[] | undefined;
    if (perMinute !== undefined) {
      window = (this.windows.get(senderUid) ?? []).filter((at) => nowMs - at < MINUTE_MS);
      if (window.length >= perMinute) {
        this.windows.set(senderUid, window);
        const last = this.rateNotified.get(senderUid);
        const notify = last === undefined || nowMs - last >= MINUTE_MS;
        if (notify) this.rateNotified.set(senderUid, nowMs);
        return { allowed: false, reply: RATE_LIMIT_REPLY, notify };
      }
    }
    if (perDay !== undefined && this.dayCount >= perDay) {
      const notify = !this.dayNotified.has(senderUid);
      this.dayNotified.add(senderUid);
      return { allowed: false, reply: DAILY_CAP_REPLY, notify };
    }

    if (window !== undefined) {
      window.push(nowMs);
      this.windows.set(senderUid, window);
      if (this.windows.size > 1000) this.sweep(nowMs);
    }
    if (perDay !== undefined) this.dayCount += 1;
    return { allowed: true };
  }

  private sweep(nowMs: number): void {
    for (const [sender, times] of this.windows) {
      if (times.every((at) => nowMs - at >= MINUTE_MS)) this.windows.delete(sender);
    }
    for (const [sender, at] of this.rateNotified) {
      if (nowMs - at >= MINUTE_MS) this.rateNotified.delete(sender);
    }
  }
}
