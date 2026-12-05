import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import { PresenceBroadcaster } from '../../src/bot/presence.js';
import { parseEvent } from '../../src/tak/cot.js';

const BOT = { callsign: 'RELAY-2', latitude: -41.2, longitude: 174.7, groupName: 'Cyan', role: 'Team Member', cotType: 'a-n-G-U-C-I' };

afterEach(() => mock.timers.reset());

describe('PresenceBroadcaster', () => {
  it('sends after 1 s and then every 8 s with group, role and CoT type', () => {
    mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.parse('2025-01-01T00:00:00Z') });
    const sent: string[] = [];
    const presence = new PresenceBroadcaster({ bot: BOT, send: (xml) => (sent.push(xml), true), isReady: () => true });
    presence.start();
    mock.timers.tick(999);
    assert.equal(sent.length, 0);
    mock.timers.tick(1);
    assert.equal(sent.length, 1);
    mock.timers.tick(7999);
    assert.equal(sent.length, 1);
    mock.timers.tick(1);
    assert.equal(sent.length, 2);
    mock.timers.tick(16_000);
    assert.equal(sent.length, 4);
    assert.equal(parseEvent(sent[0]!).type, 'a-n-G-U-C-I');
    assert.match(sent[0]!, /<__group name="Cyan" role="Team Member"\/>/);
    presence.stop();
    mock.timers.tick(20_000);
    assert.equal(sent.length, 4);
  });

  it('sends nothing while not ready', () => {
    mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 0 });
    const sent: string[] = [];
    let ready = false;
    const presence = new PresenceBroadcaster({ bot: BOT, send: (xml) => (sent.push(xml), true), isReady: () => ready });
    presence.start();
    mock.timers.tick(30_000);
    assert.equal(sent.length, 0);
    ready = true;
    mock.timers.tick(8000);
    assert.equal(sent.length, 1);
    presence.stop();
  });
});
