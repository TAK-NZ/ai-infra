import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BUSY_REPLY, DAILY_CAP_REPLY, Limits, RATE_LIMIT_REPLY } from '../../src/bot/limits.js';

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

  it('caps all senders together per minute, however many sender ids they use', () => {
    let now = Date.parse('2025-01-01T00:00:00Z');
    const limits = new Limits({ maxAgentCallsPerMinute: 3 }, () => new Date(now));
    for (const sender of ['a', 'b', 'c']) assert.equal(limits.check(sender).allowed, true);
    const blocked = limits.check('d');
    assert.ok(!blocked.allowed);
    assert.equal(blocked.reply, BUSY_REPLY);
    assert.equal(blocked.notify, true);
    const again = limits.check('d');
    assert.ok(!again.allowed && !again.notify);
    const other = limits.check('e');
    assert.ok(!other.allowed && other.notify);
    now += 61_000;
    assert.equal(limits.check('d').allowed, true);
  });
  it('counts a refused message against no limit', () => {
    let now = Date.parse('2025-01-01T00:00:00Z');
    const limits = new Limits({ perSenderPerMinute: 5, maxAgentCallsPerMinute: 2, maxAgentCallsPerDay: 3 }, () => new Date(now));
    assert.equal(limits.check('a').allowed, true);
    assert.equal(limits.check('b').allowed, true);
    for (let i = 0; i < 10; i++) assert.ok(!limits.check('c').allowed); // busy
    now += 61_000;
    assert.equal(limits.check('c').allowed, true); // third accepted call of the day
    now += 61_000;
    const daily = limits.check('c');
    assert.ok(!daily.allowed);
    assert.equal(daily.reply, DAILY_CAP_REPLY);
  });
  it('checks the sender window before the bot window and the daily budget', () => {
    const now = Date.parse('2025-01-01T00:00:00Z');
    const limits = new Limits({ perSenderPerMinute: 1, maxAgentCallsPerMinute: 1, maxAgentCallsPerDay: 1 }, () => new Date(now));
    assert.equal(limits.check('a').allowed, true);
    const refused = limits.check('a');
    assert.ok(!refused.allowed);
    assert.equal(refused.reply, RATE_LIMIT_REPLY);
    const busy = limits.check('b');
    assert.ok(!busy.allowed);
    assert.equal(busy.reply, BUSY_REPLY);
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
