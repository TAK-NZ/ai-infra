import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { RENEW_BEFORE_DAYS, ensureCertificate } from '../../src/tak/cert-lifecycle.js';
import type { CertStore, PasswordSource, StoredCredentials } from '../../src/tak/cert-store.js';
import { enroll } from '../../src/tak/enroll.js';
import { FakeTakServer } from '../helpers/fake-tak.js';

class MemoryStore implements CertStore {
  saves = 0;
  constructor(public value?: StoredCredentials) {}
  async load(): Promise<StoredCredentials | undefined> {
    return this.value;
  }
  async save(credentials: StoredCredentials): Promise<void> {
    this.saves += 1;
    this.value = credentials;
  }
}

const passwords: PasswordSource = { get: async () => 'secret' };
const UID = 'RELAY-First-Responder-Bot';

describe('ensureCertificate', () => {
  let tak: FakeTakServer;
  before(async () => {
    tak = await FakeTakServer.start();
  });
  after(async () => {
    await tak.stop();
  });

  const deps = (store: CertStore, now = new Date()) => ({
    store,
    passwords,
    now: () => now,
    clientUid: UID,
    enroll: (password: string) => enroll({ host: 'localhost', port: tak.enrollPort, username: 'svc-test', password, clientUid: UID, trustedCaPem: tak.ca.join('\n') }),
  });

  function stored(days: number, clientUid: string | undefined = UID): StoredCredentials {
    const issued = tak.issueClient('svc-test', days);
    return { cert: issued.cert, key: issued.key, ca: issued.ca, notAfter: new Date(Date.now() + days * 86_400_000).toISOString(), enrolledAt: new Date().toISOString(), clientUid };
  }

  it('enrolls when nothing is stored and saves before returning', async () => {
    const store = new MemoryStore();
    const before = tak.enrollments.length;
    const result = await ensureCertificate(deps(store));
    assert.equal(result.enrolled, true);
    assert.equal(tak.enrollments.length, before + 1);
    assert.equal(store.saves, 1);
    assert.equal(store.value?.cert, result.credentials.cert);
    assert.equal(store.value?.ca.length, 2);
    assert.equal(store.value?.clientUid, UID);
    assert.equal(tak.enrollments.at(-1)?.clientUid, UID);
    assert.ok(new Date(store.value!.notAfter).getTime() > Date.now());
  });

  it('does not enroll when a valid certificate is stored', async () => {
    const store = new MemoryStore(stored(200));
    const before = tak.enrollments.length;
    const result = await ensureCertificate(deps(store));
    assert.equal(result.enrolled, false);
    assert.equal(tak.enrollments.length, before);
    assert.equal(store.saves, 0);
  });

  it(`enrolls exactly once when fewer than ${RENEW_BEFORE_DAYS} days are left`, async () => {
    const store = new MemoryStore(stored(RENEW_BEFORE_DAYS - 5));
    const old = store.value!.cert;
    const before = tak.enrollments.length;
    const result = await ensureCertificate(deps(store));
    assert.equal(result.enrolled, true);
    assert.equal(tak.enrollments.length, before + 1);
    assert.notEqual(result.credentials.cert, old);
    assert.equal(store.saves, 1);
  });

  it('treats a certificate just over 60 days as current', async () => {
    const store = new MemoryStore(stored(RENEW_BEFORE_DAYS + 2));
    assert.equal((await ensureCertificate(deps(store))).enrolled, false);
  });

  it('uses an injected clock', async () => {
    const store = new MemoryStore(stored(200));
    const later = new Date(Date.now() + 150 * 86_400_000);
    assert.equal((await ensureCertificate(deps(store, later))).enrolled, true);
  });

  it('keeps a still-valid certificate and reports the error when renewal fails', async () => {
    const store = new MemoryStore(stored(10));
    const result = await ensureCertificate({ ...deps(store), enroll: async () => { throw new Error('server down'); } });
    assert.equal(result.enrolled, false);
    assert.equal(result.error?.message, 'server down');
    assert.equal(result.credentials, store.value);
  });

  it('throws when renewal fails and the stored certificate has expired', async () => {
    const store = new MemoryStore(stored(10));
    const later = new Date(Date.now() + 30 * 86_400_000);
    await assert.rejects(ensureCertificate({ ...deps(store, later), enroll: async () => { throw new Error('server down'); } }), /server down/);
  });

  it('throws when nothing is stored and enrollment fails', async () => {
    await assert.rejects(ensureCertificate({ ...deps(new MemoryStore()), enroll: async () => { throw new Error('nope'); } }), /nope/);
  });

  it('enrolls again when the stored certificate has no clientUid', async () => {
    const store = new MemoryStore({ ...stored(200), clientUid: undefined });
    const before = tak.enrollments.length;
    const result = await ensureCertificate(deps(store));
    assert.equal(result.enrolled, true);
    assert.equal(tak.enrollments.length, before + 1);
    assert.equal(tak.enrollments.at(-1)?.clientUid, UID);
    assert.equal(store.value?.clientUid, UID);
    assert.equal(store.saves, 1);
  });
  it('enrolls again when the callsign, and so the clientUid, changed', async () => {
    const store = new MemoryStore(stored(200, 'OLD-Callsign'));
    const old = store.value!.cert;
    const result = await ensureCertificate(deps(store));
    assert.equal(result.enrolled, true);
    assert.notEqual(result.credentials.cert, old);
    assert.equal(store.value?.clientUid, UID);
  });
  it('keeps a valid certificate with another clientUid when enrolling again fails', async () => {
    const store = new MemoryStore(stored(200, 'OLD-Callsign'));
    const result = await ensureCertificate({ ...deps(store), enroll: async () => { throw new Error('server down'); } });
    assert.equal(result.enrolled, false);
    assert.equal(result.error?.message, 'server down');
    assert.equal(store.value?.clientUid, 'OLD-Callsign');
  });
  it('treats an unreadable stored certificate as absent', async () => {
    const store = new MemoryStore({ ...stored(200), cert: 'not a certificate' });
    assert.equal((await ensureCertificate(deps(store))).enrolled, true);
  });
});
