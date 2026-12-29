import { generateKeyPairSync } from 'node:crypto';
import https from 'node:https';
import { XMLParser } from 'fast-xml-parser';
import forge from 'node-forge';

export interface EnrollOptions {
  host: string;
  port: number;
  username: string;
  password: string;
  /** Sent as `clientUid`. TAK Server with `validateClientUid` expects it to match the UID of the client's position reports. */
  clientUid: string;
  /** PEM trusted for the enrollment endpoint. The system trust store is used when unset. */
  trustedCaPem?: string | undefined;
  timeoutMs?: number | undefined;
}

export interface EnrollResult {
  certPem: string;
  keyPem: string;
  /** CA chain in `ca0..caN` order, PEM encoded */
  caPems: string[];
}

export class EnrollmentError extends Error {
  readonly status: number | undefined;
  readonly retryable: boolean;
  constructor(message: string, status?: number, retryable = true) {
    super(message);
    this.name = 'EnrollmentError';
    this.status = status;
    this.retryable = retryable;
  }
}

interface HttpResult {
  status: number;
  body: string;
}

function request(options: EnrollOptions, method: 'GET' | 'POST', path: string, headers: Record<string, string>, body?: string): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: options.host,
        port: options.port,
        method,
        path,
        headers: body === undefined ? headers : { ...headers, 'Content-Length': Buffer.byteLength(body) },
        rejectUnauthorized: true,
        timeout: options.timeoutMs ?? 30_000,
        ...(options.trustedCaPem !== undefined ? { ca: options.trustedCaPem } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('request timed out')));
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function failure(step: string, result: HttpResult): EnrollmentError {
  // 401 and 403 are retryable: a new account or a group change takes minutes to reach TAK Server.
  const retryable = result.status === 401 || result.status === 403 || result.status === 408 || result.status === 429 || result.status >= 500;
  return new EnrollmentError(`${step} failed with HTTP ${result.status}`, result.status, retryable);
}

const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: true });

/** O and OU of the certificate subject, from `GET /Marti/api/tls/config` */
export function parseNameEntries(configXml: string): { o?: string; ou?: string } {
  const parsed = xml.parse(configXml) as { certificateConfig?: { nameEntries?: { nameEntry?: unknown } } };
  const raw = parsed.certificateConfig?.nameEntries?.nameEntry;
  const entries = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  const result: { o?: string; ou?: string } = {};
  for (const entry of entries as Array<Record<string, string>>) {
    if (entry['@_name'] === 'O') result.o = entry['@_value'];
    if (entry['@_name'] === 'OU') result.ou = entry['@_value'];
  }
  return result;
}

/** Wrap bare base64 in PEM markers. Text that already has markers is returned as it is. */
export function toPem(value: string): string {
  if (value.includes('-----BEGIN')) return value.trim();
  const body = value.replace(/\s+/g, '');
  const lines = body.match(/.{1,64}/g) ?? [];
  return `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----`;
}

/** Subject order is O, OU, CN as TAK Server expects */
function createCsr(username: string, name: { o?: string; ou?: string }): { csrPem: string; keyPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const forgePrivate = forge.pki.privateKeyFromPem(keyPem);
  const forgePublic = forge.pki.publicKeyFromPem(publicKey.export({ type: 'spki', format: 'pem' }).toString());
  const csr = forge.pki.createCertificationRequest();
  csr.publicKey = forgePublic;
  const subject: forge.pki.CertificateField[] = [];
  if (name.o) subject.push({ shortName: 'O', value: name.o });
  if (name.ou) subject.push({ shortName: 'OU', value: name.ou });
  subject.push({ shortName: 'CN', value: username });
  csr.setSubject(subject);
  csr.sign(forgePrivate, forge.md.sha256.create());
  return { csrPem: forge.pki.certificationRequestToPem(csr), keyPem };
}

/** The CA chain of a signClient response, ordered by the number in `ca<N>` */
export function caChain(signed: Record<string, unknown>): string[] {
  return Object.keys(signed)
    .map((key) => /^ca(\d+)$/.exec(key))
    .filter((match): match is RegExpExecArray => match !== null && typeof signed[match[0]] === 'string' && signed[match[0]] !== '')
    .sort((a, b) => Number(a[1]) - Number(b[1]))
    .map((match) => toPem(String(signed[match[0]])));
}

/**
 * Enroll a client certificate with TAK Server (port 8446) using the account's password.
 * The password is only sent in the Authorization header and never logged.
 */
export async function enroll(options: EnrollOptions): Promise<EnrollResult> {
  const auth = `Basic ${Buffer.from(`${options.username}:${options.password}`).toString('base64')}`;
  const config = await request(options, 'GET', '/Marti/api/tls/config', { Authorization: auth });
  if (config.status !== 200) throw failure('Reading the TLS configuration', config);
  let name: { o?: string; ou?: string };
  try {
    name = parseNameEntries(config.body);
  } catch (error) {
    throw new EnrollmentError(`The TLS configuration is not valid XML: ${(error as Error).message}`, undefined, false);
  }

  const { csrPem, keyPem } = createCsr(options.username, name);
  const query = `clientUid=${encodeURIComponent(options.clientUid)}&version=3`;
  const signed = await request(
    options,
    'POST',
    `/Marti/api/tls/signClient/v2?${query}`,
    { Authorization: auth, 'Content-Type': 'text/plain', Accept: 'application/json' },
    csrPem,
  );
  if (signed.status !== 200) throw failure('Signing the certificate request', signed);

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(signed.body) as Record<string, unknown>;
  } catch {
    throw new EnrollmentError('The signing response is not valid JSON', undefined, false);
  }
  if (typeof parsed.signedCert !== 'string' || parsed.signedCert === '') {
    throw new EnrollmentError('The signing response has no signedCert', undefined, false);
  }
  return { certPem: toPem(parsed.signedCert), keyPem, caPems: caChain(parsed) };
}
