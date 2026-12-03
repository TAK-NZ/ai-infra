import { EventEmitter } from 'node:events';
import { isIP } from 'node:net';
import tls from 'node:tls';
import { silentLogger, type Logger } from '../log.js';
import { CotFramer } from './cot.js';

export const RECONNECT_MIN_MS = 5_000;
export const RECONNECT_MAX_MS = 300_000;

export interface TlsCredentials {
  cert: string;
  key: string;
  /** Trusted CA chain, PEM */
  ca: string[];
}

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const realTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/** Doubles from `min` up to `max`, plus up to 20 % jitter, never above `max` */
export function backoffDelay(attempt: number, min: number, max: number, random: () => number = Math.random): number {
  const base = Math.min(max, min * 2 ** Math.min(attempt, 30));
  return Math.min(max, Math.round(base * (1 + 0.2 * random())));
}

export interface TakConnectionOptions {
  host: string;
  port: number;
  credentials: TlsCredentials;
  /** Name checked against the server certificate. Defaults to host. */
  tlsServerName?: string | undefined;
  minBackoffMs?: number;
  maxBackoffMs?: number;
  log?: Logger;
  timers?: Timers;
  random?: () => number;
}

/**
 * mTLS CoT stream to TAK Server. The server certificate is always verified against the
 * stored CA chain. Reconnects with exponential backoff until `close()`.
 *
 * Events: `connected`, `event` (one framed XML document), `close` (each loss of the
 * connection), `error` (only emitted while a listener is attached).
 */
export class TakConnection extends EventEmitter {
  private socket: tls.TLSSocket | undefined;
  private isConnected = false;
  private closed = false;
  private attempt = 0;
  private timer: unknown;
  private readonly log: Logger;
  private readonly timers: Timers;

  constructor(private readonly options: TakConnectionOptions) {
    super();
    this.log = options.log ?? silentLogger;
    this.timers = options.timers ?? realTimers;
  }

  get connected(): boolean {
    return this.isConnected;
  }

  start(): void {
    this.open();
  }

  send(xml: string): boolean {
    if (!this.isConnected || !this.socket || this.socket.destroyed) return false;
    this.socket.write(xml);
    return true;
  }

  /** Drop the current connection (if any) and reconnect after the backoff delay */
  reconnect(): void {
    this.socket?.destroy();
  }

  /** Call once the bot is ready so the next failure starts from the shortest delay */
  markHealthy(): void {
    this.attempt = 0;
  }

  close(): void {
    this.closed = true;
    if (this.timer !== undefined) this.timers.clearTimeout(this.timer);
    this.timer = undefined;
    this.socket?.destroy();
  }

  private open(): void {
    if (this.closed) return;
    this.timer = undefined;
    const { host, port, credentials } = this.options;
    const servername = this.options.tlsServerName ?? (isIP(host) ? undefined : host);
    const socket = tls.connect({
      host,
      port,
      cert: credentials.cert,
      key: credentials.key,
      ca: credentials.ca,
      rejectUnauthorized: true,
      ...(servername !== undefined ? { servername } : {}),
    });
    this.socket = socket;
    socket.setKeepAlive(true, 30_000);
    const framer = new CotFramer((reason) => this.log.warn('Dropped CoT data', { reason }));

    socket.on('secureConnect', () => {
      if (socket !== this.socket) return;
      this.isConnected = true;
      this.log.info('Connected to TAK Server', { host, port });
      this.emit('connected');
    });
    socket.on('data', (chunk: Buffer) => {
      if (socket !== this.socket) return;
      const { events, overflow } = framer.push(chunk);
      for (const xml of events) this.emit('event', xml);
      if (overflow) {
        this.log.warn('CoT stream exceeded the size limit, dropping the connection');
        socket.destroy();
      }
    });
    socket.on('error', (error) => {
      this.log.warn('TAK connection error', { message: error.message });
      if (this.listenerCount('error') > 0) this.emit('error', error);
    });
    socket.on('close', () => {
      if (socket !== this.socket) return;
      this.socket = undefined;
      this.isConnected = false;
      this.emit('close');
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.closed) return;
    const delay = backoffDelay(this.attempt, this.options.minBackoffMs ?? RECONNECT_MIN_MS, this.options.maxBackoffMs ?? RECONNECT_MAX_MS, this.options.random);
    this.attempt += 1;
    this.log.info('Reconnecting to TAK Server', { delayMs: delay });
    this.timer = this.timers.setTimeout(() => this.open(), delay);
  }
}
