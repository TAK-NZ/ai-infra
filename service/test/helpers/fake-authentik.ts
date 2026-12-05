import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SecretStore, StoredSecret } from '../../src/provisioner/secret-store.js';

export interface LoggedRequest {
  method: string;
  /** Path without the query string */
  path: string;
  query: string;
  body: unknown;
  authorization: string | undefined;
}

export interface FakeUser {
  pk: number;
  username: string;
  name: string;
  type: string;
  attributes: Record<string, unknown>;
  /** Group pks */
  groups: string[];
  password?: string;
}

export interface FakeGroup {
  pk: string;
  name: string;
}

interface Injection {
  method: string;
  pathPattern: RegExp;
  status: number;
  retryAfter?: string;
  remaining: number;
}

/**
 * In-memory Authentik over node:http. It records every request. The list endpoints
 * return every record whose name contains the filter value, so a client that does not
 * pick the exact match is caught. Unknown methods and paths (DELETE, PATCH, remove_user)
 * answer 405 and stay in the request log.
 */
export class FakeAuthentik {
  readonly token = 'fake-token';
  readonly users: FakeUser[] = [];
  readonly groups: FakeGroup[] = [];
  readonly requests: LoggedRequest[] = [];
  private readonly injections: Injection[] = [];
  private nextUserPk = 100;
  private server: Server | undefined;
  url = '';

  addGroup(name: string): FakeGroup {
    const group = { pk: `group-${this.groups.length + 1}-${name.replace(/\W+/g, '-').toLowerCase()}`, name };
    this.groups.push(group);
    return group;
  }

  addUser(username: string, attributes: Record<string, unknown> = {}, groups: string[] = []): FakeUser {
    const user: FakeUser = { pk: this.nextUserPk++, username, name: username, type: 'internal', attributes, groups: [...groups] };
    this.users.push(user);
    return user;
  }

  /** Answer the next `times` requests that match with `status` */
  inject(method: string, pathPattern: RegExp, status: number, times = 1, retryAfter?: string): void {
    this.injections.push({ method, pathPattern, status, remaining: times, ...(retryAfter ? { retryAfter } : {}) });
  }

  calls(method: string, pathPattern: RegExp): LoggedRequest[] {
    return this.requests.filter((r) => r.method === method && pathPattern.test(r.path));
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      void this.handle(req).then(
        ({ status, body, headers }) => {
          res.writeHead(status, { 'content-type': 'application/json', ...headers });
          res.end(body === undefined ? '' : JSON.stringify(body));
        },
        () => {
          res.writeHead(500);
          res.end();
        },
      );
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  private async handle(req: IncomingMessage): Promise<{ status: number; body?: unknown; headers?: Record<string, string> }> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url ?? '/', 'http://fake');
    const method = req.method ?? 'GET';
    const body = raw.length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : undefined;
    this.requests.push({ method, path: url.pathname, query: url.search, body, authorization: req.headers.authorization });

    if (req.headers.authorization !== `Bearer ${this.token}`) return { status: 401, body: { detail: 'Invalid token' } };

    const injection = this.injections.find((i) => i.remaining > 0 && i.method === method && i.pathPattern.test(url.pathname));
    if (injection) {
      injection.remaining--;
      return { status: injection.status, body: { detail: 'injected' }, headers: injection.retryAfter ? { 'retry-after': injection.retryAfter } : {} };
    }

    if (method === 'GET' && url.pathname === '/api/v3/core/users/') {
      const filter = url.searchParams.get('username') ?? '';
      const results = this.users.filter((u) => u.username.includes(filter)).map((u) => this.publicUser(u));
      return { status: 200, body: { pagination: { count: results.length }, results } };
    }
    if (method === 'GET' && url.pathname === '/api/v3/core/groups/') {
      const filter = url.searchParams.get('name') ?? '';
      return { status: 200, body: { results: this.groups.filter((g) => g.name.includes(filter)) } };
    }
    if (method === 'POST' && url.pathname === '/api/v3/core/users/') {
      const username = String(body?.username ?? '');
      if (this.users.some((u) => u.username === username)) return { status: 400, body: { username: ['This field must be unique.'] } };
      const user = this.addUser(username, (body?.attributes as Record<string, unknown>) ?? {});
      user.name = String(body?.name ?? '');
      user.type = String(body?.type ?? 'internal');
      return { status: 201, body: this.publicUser(user) };
    }
    const setPassword = /^\/api\/v3\/core\/users\/(\d+)\/set_password\/$/.exec(url.pathname);
    if (method === 'POST' && setPassword) {
      const user = this.users.find((u) => u.pk === Number(setPassword[1]));
      if (!user) return { status: 404 };
      user.password = String(body?.password ?? '');
      return { status: 204 };
    }
    const addUser = /^\/api\/v3\/core\/groups\/([^/]+)\/add_user\/$/.exec(url.pathname);
    if (method === 'POST' && addUser) {
      const group = this.groups.find((g) => g.pk === decodeURIComponent(addUser[1] ?? ''));
      const user = this.users.find((u) => u.pk === Number(body?.pk));
      if (!group || !user) return { status: 404 };
      if (!user.groups.includes(group.pk)) user.groups.push(group.pk);
      return { status: 204 };
    }
    return { status: 405, body: { detail: 'Method not allowed' } };
  }

  private publicUser(user: FakeUser): Record<string, unknown> {
    return { pk: user.pk, username: user.username, name: user.name, type: user.type, attributes: user.attributes, groups: user.groups };
  }
}

/** In-memory SecretStore with a call log and a hook to fail the next operation */
export class MemorySecretStore implements SecretStore {
  readonly secrets = new Map<string, StoredSecret & { kmsKeyId: string | undefined }>();
  readonly calls: string[] = [];
  failNext: { op: 'get' | 'create' | 'setTag'; error: Error } | undefined;

  private maybeFail(op: 'get' | 'create' | 'setTag'): void {
    if (this.failNext?.op === op) {
      const { error } = this.failNext;
      this.failNext = undefined;
      throw error;
    }
  }

  async get(name: string): Promise<StoredSecret | undefined> {
    this.calls.push(`get ${name}`);
    this.maybeFail('get');
    const secret = this.secrets.get(name);
    return secret ? { value: secret.value, tags: { ...secret.tags } } : undefined;
  }

  async create(name: string, value: string, tags: Record<string, string>, kmsKeyId: string | undefined): Promise<void> {
    this.calls.push(`create ${name}`);
    this.maybeFail('create');
    if (this.secrets.has(name)) throw new Error(`secret ${name} already exists`);
    this.secrets.set(name, { value, tags: { ...tags }, kmsKeyId });
  }

  async setTag(name: string, key: string, value: string): Promise<void> {
    this.calls.push(`setTag ${name} ${key}=${value}`);
    this.maybeFail('setTag');
    const secret = this.secrets.get(name);
    if (!secret) throw new Error(`secret ${name} does not exist`);
    secret.tags[key] = value;
  }
}
