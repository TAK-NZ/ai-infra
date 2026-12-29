import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { HttpsGroupProbe, parseGroups } from '../../src/tak/groups.js';
import { enroll } from '../../src/tak/enroll.js';
import { FakeTakServer } from '../helpers/fake-tak.js';

describe('parseGroups', () => {
  it('counts a group as active when any direction is active', () => {
    const groups = parseGroups(
      JSON.stringify({
        data: [
          { name: 'A', direction: 'IN', active: false },
          { name: 'A', direction: 'OUT', active: true },
          { name: 'B', direction: 'IN', active: false },
        ],
      }),
    );
    assert.equal(groups.get('A'), true);
    assert.equal(groups.get('B'), false);
    assert.equal(groups.has('C'), false);
  });

  it('rejects a response without data', () => {
    assert.throws(() => parseGroups('{}'));
  });
});

describe('HttpsGroupProbe', () => {
  let tak: FakeTakServer;
  let credentials: { cert: string; key: string; ca: string[] };
  before(async () => {
    tak = await FakeTakServer.start({ groups: [{ name: 'Team 1', direction: 'IN', active: true }, { name: 'Team 2', direction: 'OUT', active: false }] });
    const result = await enroll({ host: 'localhost', port: tak.enrollPort, username: 'svc-test', password: 'secret', clientUid: 'RELAY-Bot', trustedCaPem: tak.ca.join('\n') });
    credentials = { cert: result.certPem, key: result.keyPem, ca: result.caPems };
  });
  after(async () => {
    await tak.stop();
  });

  it('reads groups with the bot client certificate', async () => {
    const groups = await new HttpsGroupProbe({ host: 'localhost', port: tak.apiPort, credentials }).heldGroups();
    assert.deepEqual([...groups], [['Team 1', true], ['Team 2', false]]);
  });

  it('fails without a trusted server certificate', async () => {
    await assert.rejects(new HttpsGroupProbe({ host: 'localhost', port: tak.apiPort, credentials: { ...credentials, ca: [] } }).heldGroups());
  });
});
