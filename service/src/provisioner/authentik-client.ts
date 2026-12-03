export interface AuthentikUser {
  /** Numeric user primary key */
  pk: number;
  username: string;
  attributes: Record<string, unknown>;
  /** Primary keys of the groups the user belongs to */
  groups: string[];
}

export interface AuthentikGroup {
  pk: string;
  name: string;
}

/**
 * The only Authentik calls the provisioner makes. There is deliberately no method to remove a user from a
 * group, delete a user or patch a user: provisioning only ever adds.
 */
export interface AuthentikClient {
  findUser(username: string): Promise<AuthentikUser | undefined>;
  createServiceAccount(username: string, name: string, attributes: Record<string, string>): Promise<AuthentikUser>;
  setPassword(userPk: number, password: string): Promise<void>;
  findGroup(name: string): Promise<AuthentikGroup | undefined>;
  addUserToGroup(groupPk: string, userPk: number): Promise<void>;
}

/** An Authentik call failed. The message carries the method, path and status, never a request body. */
export class AuthentikApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'AuthentikApiError';
    this.status = status;
  }
}

export interface FetchAuthentikOptions {
  /** Defaults to the global fetch */
  fetch?: typeof fetch;
  /** Defaults to setTimeout. Tests pass a recorder so retries do not wait. */
  sleep?: (ms: number) => Promise<void>;
  /** Total attempts per request, first try included (default 5) */
  maxAttempts?: number;
  /** First retry delay without a Retry-After header, doubled each retry (default 500) */
  baseDelayMs?: number;
  /** Upper bound for any single wait (default 30000) */
  maxDelayMs?: number;
  /** Per request timeout (default 30000) */
  timeoutMs?: number;
}

interface Page<T> {
  results?: T[];
}

interface RawUser {
  pk: number;
  username: string;
  attributes?: Record<string, unknown> | null;
  groups?: Array<string | { pk: string }> | null;
}

interface RawGroup {
  pk: string;
  name: string;
}

function toUser(raw: RawUser): AuthentikUser {
  return {
    pk: raw.pk,
    username: raw.username,
    attributes: raw.attributes ?? {},
    groups: (raw.groups ?? []).map((g) => (typeof g === 'string' ? g : String(g.pk))),
  };
}

function retryAfterMs(header: string | null): number | undefined {
  if (header === null) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(header);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return undefined;
}

/** Authentik API client over fetch: Bearer token, JSON, retry with backoff on 429 and 5xx */
export class FetchAuthentikClient implements AuthentikClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly timeoutMs: number;

  constructor(
    baseUrl: string,
    private readonly token: string,
    options: FetchAuthentikOptions = {},
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.fetchImpl = options.fetch ?? fetch;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.maxAttempts = options.maxAttempts ?? 5;
    this.baseDelayMs = options.baseDelayMs ?? 500;
    this.maxDelayMs = options.maxDelayMs ?? 30_000;
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  async findUser(username: string): Promise<AuthentikUser | undefined> {
    const page = await this.request<Page<RawUser>>('GET', `/api/v3/core/users/?username=${encodeURIComponent(username)}`);
    const match = (page.results ?? []).find((user) => user.username === username);
    return match ? toUser(match) : undefined;
  }

  async createServiceAccount(username: string, name: string, attributes: Record<string, string>): Promise<AuthentikUser> {
    const created = await this.request<RawUser>('POST', '/api/v3/core/users/', {
      username,
      name,
      is_active: true,
      type: 'service_account',
      attributes,
    });
    return toUser(created);
  }

  async setPassword(userPk: number, password: string): Promise<void> {
    await this.request('POST', `/api/v3/core/users/${userPk}/set_password/`, { password });
  }

  async findGroup(name: string): Promise<AuthentikGroup | undefined> {
    const page = await this.request<Page<RawGroup>>('GET', `/api/v3/core/groups/?name=${encodeURIComponent(name)}`);
    const match = (page.results ?? []).find((group) => group.name === name);
    return match ? { pk: match.pk, name: match.name } : undefined;
  }

  async addUserToGroup(groupPk: string, userPk: number): Promise<void> {
    await this.request('POST', `/api/v3/core/groups/${encodeURIComponent(groupPk)}/add_user/`, { pk: userPk });
  }

  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    // Only the path up to the query string goes into error messages
    const label = `${method} ${path.split('?')[0]}`;
    for (let attempt = 1; ; attempt++) {
      let response: Response | undefined;
      let failure: unknown;
      try {
        response = await this.fetchImpl(`${this.baseUrl}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${this.token}`,
            Accept: 'application/json',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (error) {
        failure = error;
      }

      if (response?.ok) {
        const text = await response.text();
        return (text.length > 0 ? JSON.parse(text) : undefined) as T;
      }

      const retryable = response === undefined || response.status === 429 || response.status >= 500;
      if (!retryable || attempt >= this.maxAttempts) {
        if (response === undefined) {
          throw new AuthentikApiError(`${label} failed: ${(failure as Error).message}`, 0);
        }
        throw new AuthentikApiError(`${label} failed with status ${response.status}`, response.status);
      }

      const hinted = response ? retryAfterMs(response.headers.get('retry-after')) : undefined;
      await response?.body?.cancel();
      const backoff = this.baseDelayMs * 2 ** (attempt - 1);
      await this.sleep(Math.min(hinted ?? backoff, this.maxDelayMs));
    }
  }
}
