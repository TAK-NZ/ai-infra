import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Limits } from '../../src/bot/limits.js';

describe('Limits', () => {
  it('allows everything when unset', () => {
    const limits = new Limits(undefined);
    for (let i = 0; i < 1000; i++) assert.deepEqual(limits.check('a'), { allowed: true });
    const empty = new Limits({});
    for (let i = 0; i < 1000; i++) assert.deepEqual(empty.check('a'), { allowed: true });
  });

  it('applies a sliding per-sender window and notifies once per window', () => {
    let now = Date.parse('2025-01-01T00:00:00Z');
    const limits = new Limits({ perSenderPerMinute: 2 }, () => new Date(now));
    assert.equal(limits.check('a').allowed, true);
    now += 10_000;
    assert.equal(limits.check('a').allowed, true);
    const first = limits.check('a');
    assert.ok(!first.allowed && first.notify);
    const second = limits.check('a');
    assert.ok(!second.allowed && !second.notify);
    assert.equal(limits.check('b').allowed, true);
    now += 51_000; // first call has left the window
    assert.equal(limits.check('a').allowed, true);
  });

  it('counts the daily budget per UTC day', () => {
    let now = Date.parse('2025-01-01T23:59:00Z');
    const limits = new Limits({ maxAgentCallsPerDay: 2 }, () => new Date(now));
    assert.equal(limits.check('a').allowed, true);
    assert.equal(limits.check('b').allowed, true);
    const blocked = limits.check('c');
    assert.ok(!blocked.allowed && blocked.notify);
    const again = limits.check('c');
    assert.ok(!again.allowed && !again.notify);
    now = Date.parse('2025-01-02T00:00:01Z');
    assert.equal(limits.check('c').allowed, true);
  });
});
