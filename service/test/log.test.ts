import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createLogger } from '../src/log.js';

function capture(): { lines: Array<Record<string, unknown>>; write: (line: string) => void } {
  const lines: Array<Record<string, unknown>> = [];
  return { lines, write: (line) => lines.push(JSON.parse(line) as Record<string, unknown>) };
}

describe('logger', () => {
  it('writes the time, level, message, base fields and fields as one JSON line', () => {
    const { lines, write } = capture();
    createLogger('info', { environment: 'Demo' }, write).child({ bot: 'RELAY' }).info('Hello', { count: 2 });
    assert.deepEqual(Object.keys(lines[0]!).sort(), ['bot', 'count', 'environment', 'level', 'message', 'time']);
    assert.equal(lines[0]!.message, 'Hello');
    assert.equal(lines[0]!.level, 'info');
  });

  it('keeps the message, level and time when a field has the same name', () => {
    const { lines, write } = capture();
    createLogger('info', {}, write).warn('TAK connection error', { message: 'read ECONNRESET', level: 'x', time: 'y' });
    assert.equal(lines[0]!.message, 'TAK connection error');
    assert.equal(lines[0]!.level, 'warn');
    assert.notEqual(lines[0]!.time, 'y');
  });

  it('drops the lines below the level', () => {
    const { lines, write } = capture();
    const log = createLogger('warn', {}, write);
    log.debug('a');
    log.info('b');
    log.warn('c');
    log.error('d');
    assert.deepEqual(lines.map((line) => line.message), ['c', 'd']);
  });
});
