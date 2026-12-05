import https from 'node:https';
import { isIP } from 'node:net';
import type { TlsCredentials } from './stream.js';

export interface GroupProbe {
  /** Group name to whether it is active for this client in any direction */
  heldGroups(): Promise<Map<string, boolean>>;
}

export interface HttpsGroupProbeOptions {
  host: string;
  port: number;
  credentials: TlsCredentials;
  tlsServerName?: string | undefined;
  timeoutMs?: number;
}

/** `GET /Marti/api/groups/all` with the bot's client certificate */
export class HttpsGroupProbe implements GroupProbe {
  constructor(private readonly options: HttpsGroupProbeOptions) {}

  heldGroups(): Promise<Map<string, boolean>> {
    const { host, port, credentials } = this.options;
    const servername = this.options.tlsServerName ?? (isIP(host) ? undefined : host);
    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          host,
          port,
          method: 'GET',
          path: '/Marti/api/groups/all',
          headers: { Accept: 'application/json' },
          cert: credentials.cert,
          key: credentials.key,
          ca: credentials.ca,
          rejectUnauthorized: true,
          ...(servername !== undefined ? { servername } : {}),
          timeout: this.options.timeoutMs ?? 30_000,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('error', reject);
          res.on('end', () => {
            if (res.statusCode !== 200) {
              reject(new Error(`Group lookup failed with HTTP ${res.statusCode}`));
              return;
            }
            try {
              resolve(parseGroups(Buffer.concat(chunks).toString('utf8')));
            } catch (error) {
              reject(error as Error);
            }
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('Group lookup timed out')));
      req.on('error', reject);
      req.end();
    });
  }
}

/** `{data: [{name, direction, active}]}`. A group counts as active when any entry for it is active. */
export function parseGroups(body: string): Map<string, boolean> {
  const parsed = JSON.parse(body) as { data?: unknown };
  if (!Array.isArray(parsed.data)) throw new Error('Group response has no data array');
  const groups = new Map<string, boolean>();
  for (const entry of parsed.data as Array<{ name?: unknown; active?: unknown }>) {
    if (typeof entry.name !== 'string') continue;
    groups.set(entry.name, (groups.get(entry.name) ?? false) || entry.active === true);
  }
  return groups;
}
