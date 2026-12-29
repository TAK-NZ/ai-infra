import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { enroll } from '../../src/tak/enroll.js';
import { TakConnection, backoffDelay, type Timers } from '../../src/tak/stream.js';
import { FakeTakServer } from '../helpers/fake-tak.js';

describe('backoffDelay', () => {
  it('grows from 5 s to 5 min with jitter and never exceeds the maximum', () => {
    assert.equal(backoffDelay(0, 5000, 300_000, () => 0), 5000);
    assert.equal(backoffDelay(1, 5000, 300_000, () => 0), 10_000);
    assert.equal(backoffDelay(0, 5000, 300_000, () => 1), 6000);
    assert.equal(backoffDelay(10, 5000, 300_000, () => 0), 300_000);
    assert.equal(backoffDelay(10, 5000, 300_000, () => 1), 300_000);
    assert.equal(backoffDelay(500, 5000, 300_000, () => 1), 300_000);
  });
});

describe('TakConnection', () => {
  let tak: FakeTakServer;
  let credentials: { cert: string; key: string; ca: string[] };
  before(async () => {
    tak = await FakeTakServer.start();
    const result = await enroll({ host: 'localhost', port: tak.enrollPort, username: 'svc-test', password: 'secret', clientUid: 'RELAY-Bot', trustedCaPem: tak.ca.join('\n') });
    credentials = { cert: result.certPem, key: result.keyPem, ca: result.caPems };
  });
  after(async () => {
    await tak.stop();
  });

  function once(connection: TakConnection, name: string): Promise<unknown> {
    return new Promise((resolve) => connection.once(name, resolve));
  }

  it('connects with its client certificate, sends events and receives framed events', async () => {
    const connection = new TakConnection({ host: 'localhost', port: tak.cotPort, credentials });
    try {
      const received: string[] = [];
      connection.on('event', (xml: string) => received.push(xml));
      const connected = once(connection, 'connected');
      connection.start();
      await connected;
      assert.equal(connection.send('<event uid="client-1" type="t-x-c-t"/>'), true);
      await tak.waitFor((xml) => xml.includes('client-1'));
      assert.ok(tak.clientNames.includes('svc-test'));

      tak.push('<event uid="s1" type="b-t-f"/><event uid="s2" type="b-t-f"><detail/></event>');
      await FakeTakServer.until(() => received.length === 2, 3000, 'two events');
      assert.deepEqual(received, ['<event uid="s1" type="b-t-f"/>', '<event uid="s2" type="b-t-f"><detail/></event>']);
    } finally {
      connection.close();
    }
  });

  it('refuses a server whose certificate was signed by a different CA', async () => {
    const other = await FakeTakServer.start();
    const connection = new TakConnection({ host: 'localhost', port: other.cotPort, credentials });
    try {
      let connected = false;
      connection.on('connected', () => { connected = true; });
      const failed = new Promise<Error>((resolve) => connection.once('error', resolve));
      connection.start();
      const error = await failed;
      assert.match((error as NodeJS.ErrnoException).code ?? error.message, /UNABLE_TO_VERIFY_LEAF_SIGNATURE|SELF_SIGNED|CERT|certificate/i);
      assert.equal(connected, false);
      assert.equal(connection.send('<event uid="x" type="t"/>'), false);
      assert.equal(other.received.length, 0);
    } finally {
      connection.close();
      await other.stop();
    }
  });

  it('checks the server name', async () => {
    const connection = new TakConnection({ host: 'localhost', port: tak.cotPort, credentials, tlsServerName: 'not-the-server.example' });
    try {
      const failed = new Promise<Error>((resolve) => connection.once('error', resolve));
      connection.start();
      assert.match((await failed).message, /altnames|hostname|match/i);
    } finally {
      connection.close();
    }
  });

  it('reconnects with backoff after the server drops it, and close() stops it', async () => {
    const delays: number[] = [];
    const pending: Array<() => void> = [];
    const timers: Timers = {
      setTimeout: (fn, ms) => {
        delays.push(ms);
        pending.push(fn);
        return pending.length;
      },
      clearTimeout: () => {},
    };
    const connection = new TakConnection({ host: 'localhost', port: tak.cotPort, credentials, timers, random: () => 0 });
    try {
      let first = once(connection, 'connected');
      connection.start();
      await first;
      await FakeTakServer.until(() => tak.clientCount > 0, 3000, 'server side connection');
      const closed = once(connection, 'close');
      tak.dropClients();
      await closed;
      assert.deepEqual(delays, [5000]);
      first = once(connection, 'connected');
      pending.shift()!();
      await first;
      await FakeTakServer.until(() => tak.clientCount > 0, 3000, 'server side connection');
      const closedAgain = once(connection, 'close');
      tak.dropClients();
      await closedAgain;
      assert.deepEqual(delays, [5000, 10_000]);
      connection.markHealthy();
      connection.close();
      pending.shift()!();
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(connection.connected, false);
    } finally {
      connection.close();
    }
  });
});
