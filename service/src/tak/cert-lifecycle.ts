import { X509Certificate } from 'node:crypto';
import type { CertStore, PasswordSource, StoredCredentials } from './cert-store.js';
import type { EnrollResult } from './enroll.js';

export const RENEW_BEFORE_DAYS = 60;
const DAY_MS = 86_400_000;

export interface EnsureCertificateDeps {
  store: CertStore;
  passwords: PasswordSource;
  /** The `clientUid` the certificate must have been enrolled with */
  clientUid: string;
  /** Enrolls with the given password */
  enroll: (password: string) => Promise<EnrollResult>;
  now: () => Date;
  renewBeforeDays?: number;
}

export interface EnsureCertificateResult {
  credentials: StoredCredentials;
  /** True when this call enrolled a new certificate */
  enrolled: boolean;
  /** Set when renewal failed and the stored certificate is still valid */
  error?: Error;
}

function expiry(credentials: StoredCredentials): Date | undefined {
  try {
    const date = new Date(new X509Certificate(credentials.cert).validTo);
    return Number.isNaN(date.getTime()) ? undefined : date;
  } catch {
    return undefined;
  }
}

/**
 * Reuse the stored certificate unless it is absent, unreadable, was enrolled with another
 * `clientUid` (or none recorded) or has fewer than `renewBeforeDays` left. Enrolls at most once per call and saves before returning.
 * When renewal fails but the stored certificate has not expired, it is kept and the
 * failure is returned in `error`.
 */
export async function ensureCertificate(deps: EnsureCertificateDeps): Promise<EnsureCertificateResult> {
  const renewBefore = (deps.renewBeforeDays ?? RENEW_BEFORE_DAYS) * DAY_MS;
  const now = deps.now();
  const stored = await deps.store.load();
  const storedExpiry = stored ? expiry(stored) : undefined;
  if (stored && storedExpiry && stored.clientUid === deps.clientUid && storedExpiry.getTime() - now.getTime() >= renewBefore) {
    return { credentials: stored, enrolled: false };
  }

  try {
    const password = await deps.passwords.get();
    const result = await deps.enroll(password);
    const issued = new X509Certificate(result.certPem);
    const credentials: StoredCredentials = {
      cert: result.certPem,
      key: result.keyPem,
      ca: result.caPems,
      notAfter: new Date(issued.validTo).toISOString(),
      enrolledAt: deps.now().toISOString(),
      clientUid: deps.clientUid,
    };
    await deps.store.save(credentials);
    return { credentials, enrolled: true };
  } catch (error) {
    if (stored && storedExpiry && storedExpiry.getTime() > now.getTime()) {
      return { credentials: stored, enrolled: false, error: error as Error };
    }
    throw error;
  }
}
