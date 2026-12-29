import { X509Certificate } from 'node:crypto';
import type { AgentClient } from '../agent/agent-client.js';
import type { ResolvedBot } from '../config/load.js';
import type { LimitsConfig } from '../config/schema.js';
import type { Logger } from '../log.js';
import { ensureCertificate } from '../tak/cert-lifecycle.js';
import type { CertStore, PasswordSource, StoredCredentials } from '../tak/cert-store.js';
import { botUidFor, type BotIdentity } from '../tak/cot.js';
import { enroll as enrollWithTak, type EnrollOptions, type EnrollResult } from '../tak/enroll.js';
import { HttpsGroupProbe, type GroupProbe } from '../tak/groups.js';
import { TakConnection, backoffDelay, type TlsCredentials } from '../tak/stream.js';
import { ChatHandler } from './handler.js';
import { Limits } from './limits.js';
import { PresenceBroadcaster } from './presence.js';

const HOUR_MS = 3_600_000;

export interface SupervisorTiming {
  presenceInitialDelayMs: number;
  presenceIntervalMs: number;
  /** How often a ready bot re-checks its groups */
  groupRecheckMs: number;
  reconnectMinMs: number;
  reconnectMaxMs: number;
  enrollRetryMinMs: number;
  enrollRetryMaxMs: number;
  /** How often the certificate expiry is checked */
  certCheckMs: number;
}

export const DEFAULT_TIMING: SupervisorTiming = {
  presenceInitialDelayMs: 1_000,
  presenceIntervalMs: 8_000,
  groupRecheckMs: 5 * 60_000,
  reconnectMinMs: 5_000,
  reconnectMaxMs: 300_000,
  enrollRetryMinMs: 30_000,
  enrollRetryMaxMs: 300_000,
  certCheckMs: 24 * HOUR_MS,
};

export interface TakEndpoint {
  host: string;
  cotPort: number;
  enrollPort: number;
  apiPort: number;
  /** Name checked against the server certificate. Defaults to host. */
  tlsServerName?: string | undefined;
  /** PEM trusted for the enrollment endpoint. The system trust store is used when unset. */
  enrollmentCaPem?: string | undefined;
}

export interface SupervisorDeps {
  bot: ResolvedBot;
  limits?: LimitsConfig | undefined;
  tak: TakEndpoint;
  store: CertStore;
  passwords: PasswordSource;
  agent: AgentClient;
  log: Logger;
  timing?: Partial<SupervisorTiming>;
  now?: () => Date;
  onReadyChange?: (ready: boolean) => void;
  /** Replaceable for tests */
  enroll?: (options: EnrollOptions) => Promise<EnrollResult>;
  probeFor?: (credentials: TlsCredentials) => GroupProbe;
}

/**
 * Runs one bot: certificate, TAK connection, group check, chat handling and presence.
 *
 * The bot is ready only while connected with every configured group held and active.
 * It sends nothing (no presence, receipts or answers) before it is ready. Group
 * membership is fixed at login, so a missing group drops the connection and the
 * reconnect backoff paces the next attempt.
 */
export class BotSupervisor {
  private readonly timing: SupervisorTiming;
  private readonly handler: ChatHandler;
  private readonly presence: PresenceBroadcaster;
  private readonly now: () => Date;
  private readonly identity: BotIdentity;
  private credentials: StoredCredentials | undefined;
  /** Issued by TAK Server but not saved yet. Reused by the next attempt so a failed save does not enroll again. */
  private unsavedEnrollment: { clientUid: string; issued: EnrollResult } | undefined;
  private connection: TakConnection | undefined;
  private isReady = false;
  private stopped = false;
  private recheckTimer: NodeJS.Timeout | undefined;
  private certTimer: NodeJS.Timeout | undefined;
  private readonly sleepers = new Set<{ timer: NodeJS.Timeout; wake: () => void }>();

  constructor(private readonly deps: SupervisorDeps) {
    this.timing = { ...DEFAULT_TIMING, ...deps.timing };
    this.now = deps.now ?? (() => new Date());
    const { bot } = deps;
    this.identity = {
      callsign: bot.callsign,
      latitude: bot.latitude,
      longitude: bot.longitude,
      groupName: bot.groupName,
      role: bot.role,
      cotType: bot.cotType,
    };
    this.handler = new ChatHandler({
      botName: bot.botName,
      bot: this.identity,
      agent: deps.agent,
      agentType: bot.agentType,
      send: (xml) => this.send(xml),
      isReady: () => this.isReady,
      limits: new Limits(deps.limits, this.now),
      log: deps.log,
      now: this.now,
    });
    this.presence = new PresenceBroadcaster({
      bot: this.identity,
      send: (xml) => this.send(xml),
      isReady: () => this.isReady,
      initialDelayMs: this.timing.presenceInitialDelayMs,
      intervalMs: this.timing.presenceIntervalMs,
      now: this.now,
    });
  }

  get ready(): boolean {
    return this.isReady;
  }

  get name(): string {
    return this.deps.bot.botName;
  }

  /** Waits for running agent calls, for tests and shutdown */
  idle(): Promise<void> {
    return this.handler.idle();
  }

  start(): void {
    this.presence.start();
    void this.bringUp();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.presence.stop();
    if (this.recheckTimer) clearTimeout(this.recheckTimer);
    if (this.certTimer) clearInterval(this.certTimer);
    for (const sleeper of this.sleepers) {
      clearTimeout(sleeper.timer);
      sleeper.wake();
    }
    this.sleepers.clear();
    this.connection?.close();
    this.connection = undefined;
    this.setReady(false);
  }

  private send(xml: string): boolean {
    if (!this.isReady || !this.connection) return false;
    return this.connection.send(xml);
  }

  private setReady(ready: boolean): void {
    if (this.isReady === ready) return;
    this.isReady = ready;
    this.deps.log.info(ready ? 'Bot is ready' : 'Bot is not ready');
    this.deps.onReadyChange?.(ready);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const sleeper = {
        timer: setTimeout(() => {
          this.sleepers.delete(sleeper);
          resolve();
        }, ms),
        wake: resolve,
      };
      this.sleepers.add(sleeper);
    });
  }

  private async ensureCertificate() {
    const { tak, bot } = this.deps;
    // The certificate carries the UID of the bot's position reports (TAK Server's validateClientUid)
    const clientUid = botUidFor(bot.callsign);
    const result = await ensureCertificate({
      store: this.deps.store,
      passwords: this.deps.passwords,
      now: this.now,
      clientUid,
      enroll: async (password) => {
        if (this.unsavedEnrollment?.clientUid === clientUid) return this.unsavedEnrollment.issued;
        const issued = await (this.deps.enroll ?? enrollWithTak)({
          host: tak.host,
          port: tak.enrollPort,
          username: bot.serviceAccount,
          password,
          clientUid,
          trustedCaPem: tak.enrollmentCaPem,
        });
        // A certificate that cannot be read is never kept: reusing it would fail every retry the same way
        new X509Certificate(issued.certPem);
        this.unsavedEnrollment = { clientUid, issued };
        return issued;
      },
    });
    // Saved, or a stored certificate was used without a failed attempt: nothing is waiting to be saved
    if (!result.error) this.unsavedEnrollment = undefined;
    return result;
  }

  /** Get a certificate, retrying with backoff, then connect */
  private async bringUp(): Promise<void> {
    const { log } = this.deps;
    for (let attempt = 0; !this.stopped; attempt++) {
      try {
        const result = await this.ensureCertificate();
        if (this.stopped) return;
        if (result.error) log.warn('Certificate renewal failed, keeping the stored certificate', { error: result.error.message });
        this.credentials = result.credentials;
        this.certTimer = setInterval(() => void this.checkCertificate(), this.timing.certCheckMs);
        this.connect();
        return;
      } catch (error) {
        const delay = backoffDelay(attempt, this.timing.enrollRetryMinMs, this.timing.enrollRetryMaxMs);
        log.error('Certificate enrollment failed', { error: (error as Error).message, retryInMs: delay });
        await this.sleep(delay);
      }
    }
  }

  private async checkCertificate(): Promise<void> {
    if (this.stopped) return;
    try {
      const result = await this.ensureCertificate();
      if (result.error) this.deps.log.warn('Certificate renewal failed, keeping the stored certificate', { error: result.error.message });
      if (result.enrolled) {
        this.credentials = result.credentials;
        this.deps.log.info('Certificate renewed, reconnecting');
        this.connect();
      }
    } catch (error) {
      this.deps.log.error('Certificate check failed', { error: (error as Error).message });
    }
  }

  private connect(): void {
    const credentials = this.credentials;
    if (!credentials || this.stopped) return;
    this.connection?.close();
    this.clearRecheck();
    this.setReady(false);
    const { tak, log } = this.deps;
    const connection = new TakConnection({
      host: tak.host,
      port: tak.cotPort,
      credentials,
      tlsServerName: tak.tlsServerName,
      minBackoffMs: this.timing.reconnectMinMs,
      maxBackoffMs: this.timing.reconnectMaxMs,
      log,
    });
    this.connection = connection;
    connection.on('connected', () => void this.onConnected(connection));
    connection.on('event', (xml: string) => {
      try {
        this.handler.handle(xml);
      } catch (error) {
        log.error('Failed to handle an event', { error: (error as Error).message });
      }
    });
    connection.on('close', () => {
      if (connection !== this.connection) return;
      this.clearRecheck();
      this.setReady(false);
    });
    connection.on('error', () => {});
    connection.start();
  }

  private probe(credentials: TlsCredentials): GroupProbe {
    const { tak } = this.deps;
    return (
      this.deps.probeFor?.(credentials) ??
      new HttpsGroupProbe({ host: tak.host, port: tak.apiPort, credentials, tlsServerName: tak.tlsServerName })
    );
  }

  /** Configured groups that are not held and active */
  private async missingGroups(): Promise<string[]> {
    if (!this.credentials) return [...this.deps.bot.groups];
    const held = await this.probe(this.credentials).heldGroups();
    return this.deps.bot.groups.filter((group) => held.get(group) !== true);
  }

  private async onConnected(connection: TakConnection): Promise<void> {
    const { log } = this.deps;
    let missing: string[];
    try {
      missing = await this.missingGroups();
    } catch (error) {
      if (connection !== this.connection) return;
      log.error('Group check failed, the bot stays not ready', { error: (error as Error).message });
      connection.reconnect();
      return;
    }
    if (connection !== this.connection || !connection.connected) return;
    if (missing.length > 0) {
      log.warn('Bot is not in all of its groups', { missing });
      connection.reconnect();
      return;
    }
    connection.markHealthy();
    this.setReady(true);
    this.scheduleRecheck(connection);
  }

  private scheduleRecheck(connection: TakConnection): void {
    this.clearRecheck();
    this.recheckTimer = setTimeout(() => void this.recheck(connection), this.timing.groupRecheckMs);
  }

  private clearRecheck(): void {
    if (this.recheckTimer) clearTimeout(this.recheckTimer);
    this.recheckTimer = undefined;
  }

  private async recheck(connection: TakConnection): Promise<void> {
    if (connection !== this.connection || this.stopped) return;
    try {
      const missing = await this.missingGroups();
      if (connection !== this.connection) return;
      if (missing.length > 0) {
        this.deps.log.warn('Bot lost groups', { missing });
        this.setReady(false);
        connection.reconnect();
        return;
      }
    } catch (error) {
      // A failed lookup says nothing about membership, so the state stays as it is.
      this.deps.log.warn('Group re-check failed', { error: (error as Error).message });
    }
    if (connection === this.connection && connection.connected) this.scheduleRecheck(connection);
  }
}
