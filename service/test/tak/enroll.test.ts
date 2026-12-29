import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { EnrollmentError, enroll, parseNameEntries, toPem } from '../../src/tak/enroll.js';
import { FakeTakServer } from '../helpers/fake-tak.js';

describe('enroll', () => {
  let tak: FakeTakServer;
  before(async () => {
    tak = await FakeTakServer.start();
  });
  after(async () => {
    await tak.stop();
  });

  it('sends Basic auth and a CSR with O, OU and CN, the given clientUid and version=3', async () => {
    const result = await enroll({ host: 'localhost', port: tak.enrollPort, username: 'svc-test', password: 'secret', clientUid: 'RELAY-First-Responder-Bot', trustedCaPem: tak.ca.join('\n') });
    const request = tak.enrollments.at(-1);
    assert.ok(request);
    assert.equal(request.authorization, `Basic ${Buffer.from('svc-test:secret').toString('base64')}`);
    assert.equal(request.subjectOrder, 'O,OU,CN');
    assert.equal(request.commonName, 'svc-test');
    assert.equal(request.clientUid, 'RELAY-First-Responder-Bot');
    assert.equal(request.version, '3');
    assert.equal(request.contentType, 'text/plain');

    const cert = new X509Certificate(result.certPem);
    assert.match(cert.subject, /CN=svc-test/);
    assert.match(cert.subject, /O=TAK/);
    assert.match(cert.subject, /OU=TAK Unit/);
    assert.match(result.keyPem, /BEGIN PRIVATE KEY/);
    assert.equal(result.caPems.length, 2);
    assert.match(new X509Certificate(result.caPems[0]!).subject, /Intermediate/);
    assert.match(new X509Certificate(result.caPems[1]!).subject, /Root/);
  });

  it('marks 401 as retryable and does not leak the password', async () => {
    await assert.rejects(
      enroll({ host: 'localhost', port: tak.enrollPort, username: 'svc-test', password: 'wrong-password', clientUid: 'RELAY-Bot', trustedCaPem: tak.ca.join('\n') }),
      (error: unknown) => {
        assert.ok(error instanceof EnrollmentError);
        assert.equal(error.status, 401);
        assert.equal(error.retryable, true);
        assert.doesNotMatch(error.message, /wrong-password/);
        return true;
      },
    );
  });

  it('refuses an enrollment endpoint the trusted CA did not sign', async () => {
    const other = await FakeTakServer.start();
    try {
      await assert.rejects(enroll({ host: 'localhost', port: other.enrollPort, username: 'svc-test', password: 'secret', clientUid: 'RELAY-Bot', trustedCaPem: tak.ca.join('\n') }));
    } finally {
      await other.stop();
    }
  });

  it('parses name entries and wraps bare base64', () => {
    assert.deepEqual(
      parseNameEntries('<ns2:certificateConfig xmlns:ns2="x"><nameEntries><nameEntry name="OU" value="U"/><nameEntry name="O" value="Org"/></nameEntries></ns2:certificateConfig>'),
      { o: 'Org', ou: 'U' },
    );
    assert.deepEqual(parseNameEntries('<ns2:certificateConfig xmlns:ns2="x"/>'), {});
    assert.equal(toPem('QUJD\nREVG'), '-----BEGIN CERTIFICATE-----\nQUJDREVG\n-----END CERTIFICATE-----');
    assert.equal(toPem('-----BEGIN CERTIFICATE-----\nAA\n-----END CERTIFICATE-----\n'), '-----BEGIN CERTIFICATE-----\nAA\n-----END CERTIFICATE-----');
  });
});
