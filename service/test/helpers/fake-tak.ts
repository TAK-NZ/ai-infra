import { generateKeyPairSync, randomBytes } from 'node:crypto';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import tls from 'node:tls';
import forge from 'node-forge';
import { CotFramer } from '../../src/tak/cot.js';

const DAY_MS = 86_400_000;

interface KeyPair {
  keyPem: string;
  privateKey: forge.pki.rsa.PrivateKey;
  publicKey: forge.pki.rsa.PublicKey;
}

function newKey(): KeyPair {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return {
    keyPem,
    privateKey: forge.pki.privateKeyFromPem(keyPem) as forge.pki.rsa.PrivateKey,
    publicKey: forge.pki.publicKeyFromPem(pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()) as forge.pki.rsa.PublicKey,
  };
}

interface IssueOptions {
  subject: forge.pki.CertificateField[];
  publicKey: forge.pki.rsa.PublicKey;
  issuer: forge.pki.CertificateField[];
  issuerKey: forge.pki.rsa.PrivateKey;
  extensions: object[];
  /** Days from now. Negative values give an expired certificate. */
  days: number;
}

function issue(options: IssueOptions): string {
  const cert = forge.pki.createCertificate();
  cert.publicKey = options.publicKey;
  cert.serialNumber = `01${randomBytes(8).toString('hex')}`;
  cert.validity.notBefore = new Date(Date.now() - 2 * DAY_MS);
  cert.validity.notAfter = new Date(Date.now() + options.days * DAY_MS);
  cert.setSubject(options.subject);
  cert.setIssuer(options.issuer);
  cert.setExtensions(options.extensions);
  cert.sign(options.issuerKey, forge.md.sha256.create());
  return forge.pki.certificateToPem(cert);
}

const caExtensions = [
  { name: 'basicConstraints', cA: true, critical: true },
  { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
];

function bare(pem: string): string {
  return pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
}

export interface GroupEntry {
  name: string;
  direction: 'IN' | 'OUT';
  active: boolean;
}

export interface EnrollmentRecord {
  authorization: string | undefined;
  clientUid: string | null;
  version: string | null;
  contentType: string | undefined;
  /** Subject attribute short names in CSR order, e.g. `O,OU,CN` */
  subjectOrder: string;
  commonName: string;
}

export interface FakeTakOptions {
  /** Validity of issued client certificates in days. Default 365. */
  clientCertDays?: number;
  /** Account name to password accepted on the enrollment endpoint */
  accounts?: Record<string, string>;
  groups?: GroupEntry[];
}

/**
 * A throwaway TAK Server: a CoT TLS listener that requires client certificates, an enrollment
 * HTTPS endpoint (the 8446 role) and a groups HTTPS endpoint (the 8443 role). The PKI has a
 * root and an intermediate CA, so `ca` has two entries.
 */
export class FakeTakServer {
  /** CA chain as served in `ca0` (intermediate) and `ca1` (root), PEM */
  readonly ca: string[];
  cotPort = 0;
  enrollPort = 0;
  apiPort = 0;
  readonly received: string[] = [];
  readonly clientNames: string[] = [];
  readonly enrollments: EnrollmentRecord[] = [];
  groups: GroupEntry[];
  /** Number of upcoming enrollment requests to answer with 401 */
  rejectEnrollments = 0;
  clientCertDays: number;
  readonly accounts: Record<string, string>;

  private readonly sockets = new Set<tls.TLSSocket>();
  private servers: Array<{ close(cb?: () => void): unknown }> = [];
  private readonly intermediate: { pem: string; key: KeyPair; subject: forge.pki.CertificateField[] };
  private readonly rootPem: string;
  private readonly server: { key: string; chainPem: string };

  private constructor(options: FakeTakOptions) {
    this.clientCertDays = options.clientCertDays ?? 365;
    this.accounts = options.accounts ?? { 'svc-test': 'secret' };
    this.groups = options.groups ?? [];

    const rootKey = newKey();
    const rootSubject = [{ shortName: 'CN', value: 'Fake TAK Root CA' }];
    this.rootPem = issue({ subject: rootSubject, issuer: rootSubject, publicKey: rootKey.publicKey, issuerKey: rootKey.privateKey, extensions: caExtensions, days: 3650 });

    const intermediateKey = newKey();
    const intermediateSubject = [{ shortName: 'CN', value: 'Fake TAK Intermediate CA' }];
    const intermediatePem = issue({ subject: intermediateSubject, issuer: rootSubject, publicKey: intermediateKey.publicKey, issuerKey: rootKey.privateKey, extensions: caExtensions, days: 3650 });
    this.intermediate = { pem: intermediatePem, key: intermediateKey, subject: intermediateSubject };
    this.ca = [intermediatePem, this.rootPem];

    const serverKey = newKey();
    const serverPem = issue({
      subject: [{ shortName: 'CN', value: 'takserver' }],
      issuer: intermediateSubject,
      publicKey: serverKey.publicKey,
      issuerKey: intermediateKey.privateKey,
      extensions: [
        { name: 'basicConstraints', cA: false },
        { name: 'extKeyUsage', serverAuth: true },
        { name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, { type: 2, value: 'takserver' }, { type: 7, ip: '127.0.0.1' }] },
      ],
      days: 365,
    });
    this.server = { key: serverKey.keyPem, chainPem: serverPem + intermediatePem };
  }

  static async start(options: FakeTakOptions = {}): Promise<FakeTakServer> {
    const fake = new FakeTakServer(options);
    await fake.listen();
    return fake;
  }

  /** Issue a client certificate directly, for tests that need a specific validity */
  issueClient(commonName: string, days: number): { cert: string; key: string; ca: string[] } {
    const key = newKey();
    const cert = issue({
      subject: [{ shortName: 'CN', value: commonName }],
      issuer: this.intermediate.subject,
      publicKey: key.publicKey,
      issuerKey: this.intermediate.key.privateKey,
      extensions: [{ name: 'basicConstraints', cA: false }, { name: 'extKeyUsage', clientAuth: true }],
      days,
    });
    return { cert, key: key.keyPem, ca: this.ca };
  }

  /** Send an event to every connected client */
  push(xml: string): void {
    for (const socket of this.sockets) socket.write(xml);
  }

  /** Close every client connection from the server side */
  dropClients(): void {
    for (const socket of this.sockets) socket.destroy();
  }

  get clientCount(): number {
    return this.sockets.size;
  }

  async waitFor(predicate: (xml: string) => boolean, timeoutMs = 5000): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.received.find(predicate);
      if (found !== undefined) return found;
      if (Date.now() > deadline) throw new Error(`Timed out waiting for an event. Received: ${this.received.join('\n')}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  /** Resolve once `predicate()` holds */
  static async until(predicate: () => boolean, timeoutMs = 5000, message = 'condition'): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${message}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  async stop(): Promise<void> {
    this.dropClients();
    await Promise.all(this.servers.map((server) => new Promise<void>((resolve) => { server.close(() => resolve()); })));
    this.servers = [];
  }

  private authorised(header: string | undefined): string | undefined {
    if (!header?.startsWith('Basic ')) return undefined;
    const [user, ...rest] = Buffer.from(header.slice(6), 'base64').toString('utf8').split(':');
    return user !== undefined && this.accounts[user] === rest.join(':') ? user : undefined;
  }

  private async listen(): Promise<void> {
    const trust = [this.rootPem, this.intermediate.pem];

    const cot = tls.createServer({ key: this.server.key, cert: this.server.chainPem, ca: trust, requestCert: true, rejectUnauthorized: true }, (socket) => {
      this.sockets.add(socket);
      const peer = socket.getPeerCertificate();
      this.clientNames.push(String(peer.subject?.CN ?? ''));
      const framer = new CotFramer();
      socket.on('data', (chunk: Buffer) => this.received.push(...framer.push(chunk).events));
      socket.on('error', () => {});
      socket.on('close', () => this.sockets.delete(socket));
    });
    cot.on('tlsClientError', () => {});

    const enrollment = https.createServer({ key: this.server.key, cert: this.server.chainPem }, (req, res) => {
      const url = new URL(req.url ?? '/', 'https://localhost');
      const user = this.authorised(req.headers.authorization);
      if (this.rejectEnrollments > 0 && url.pathname.endsWith('/signClient/v2')) {
        this.rejectEnrollments -= 1;
        res.writeHead(401).end();
        return;
      }
      if (!user) {
        res.writeHead(401).end();
        return;
      }
      if (req.method === 'GET' && url.pathname === '/Marti/api/tls/config') {
        res.writeHead(200, { 'Content-Type': 'application/xml' });
        res.end(
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><ns2:certificateConfig xmlns:ns2="com.bbn.marti.config"><nameEntries><nameEntry name="O" value="TAK"/><nameEntry name="OU" value="TAK Unit"/></nameEntries></ns2:certificateConfig>',
        );
        return;
      }
      if (req.method === 'POST' && url.pathname === '/Marti/api/tls/signClient/v2') {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          const csr = forge.pki.certificationRequestFromPem(Buffer.concat(chunks).toString('utf8'));
          if (!csr.verify()) {
            res.writeHead(400).end();
            return;
          }
          const commonName = String(csr.subject.getField('CN')?.value ?? '');
          this.enrollments.push({
            authorization: req.headers.authorization,
            clientUid: url.searchParams.get('clientUid'),
            version: url.searchParams.get('version'),
            contentType: req.headers['content-type'],
            subjectOrder: csr.subject.attributes.map((a) => a.shortName).join(','),
            commonName,
          });
          const cert = issue({
            subject: csr.subject.attributes,
            issuer: this.intermediate.subject,
            publicKey: csr.publicKey as forge.pki.rsa.PublicKey,
            issuerKey: this.intermediate.key.privateKey,
            extensions: [{ name: 'basicConstraints', cA: false }, { name: 'extKeyUsage', clientAuth: true }],
            days: this.clientCertDays,
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ signedCert: bare(cert), ca0: bare(this.ca[0]!), ca1: bare(this.ca[1]!) }));
        });
        return;
      }
      res.writeHead(404).end();
    });

    const api = https.createServer({ key: this.server.key, cert: this.server.chainPem, ca: trust, requestCert: true, rejectUnauthorized: true }, (req, res) => {
      if (req.method === 'GET' && req.url === '/Marti/api/groups/all') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '3', type: 'Group', data: this.groups, nodeId: 'fake' }));
        return;
      }
      res.writeHead(404).end();
    });
    api.on('tlsClientError', () => {});

    this.servers = [cot, enrollment, api];
    const ports = await Promise.all(
      [cot, enrollment, api].map(
        (server) =>
          new Promise<number>((resolve) => {
            server.listen(0, 'localhost', () => resolve((server.address() as AddressInfo).port));
          }),
      ),
    );
    [this.cotPort, this.enrollPort, this.apiPort] = ports as [number, number, number];
  }
}
