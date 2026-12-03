import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MetricsReporter, emfLines } from '../../src/metrics/emf.js';

describe('emfLines', () => {
  it('reports BotsNotReady for the environment and per bot', () => {
    const now = new Date('2025-01-01T00:00:00Z');
    const lines = emfLines('Demo', [{ name: 'RELAY', ready: true }, { name: 'SENTINEL', ready: false }], now).map((l) => JSON.parse(l));
    assert.equal(lines.length, 3);
    assert.equal(lines[0].BotsNotReady, 1);
    assert.equal(lines[0].Environment, 'Demo');
    assert.equal(lines[0]._aws.Timestamp, now.getTime());
    assert.equal(lines[0]._aws.CloudWatchMetrics[0].Namespace, 'TAK/AiInfra');
    assert.deepEqual(lines[0]._aws.CloudWatchMetrics[0].Dimensions, [['Environment']]);
    assert.deepEqual(lines[0]._aws.CloudWatchMetrics[0].Metrics, [{ Name: 'BotsNotReady', Unit: 'Count' }]);
    assert.deepEqual(lines[2]._aws.CloudWatchMetrics[0].Dimensions, [['Environment', 'Bot']]);
    assert.equal(lines[1].Bot, 'RELAY');
    assert.equal(lines[1].BotReady, 1);
    assert.equal(lines[1].BotsNotReady, 0);
    assert.equal(lines[2].Bot, 'SENTINEL');
    assert.equal(lines[2].BotReady, 0);
    assert.equal(lines[2].BotsNotReady, 1);
  });

  it('reports zero with no bots', () => {
    assert.equal(JSON.parse(emfLines('Demo', [])[0]!).BotsNotReady, 0);
  });
});

describe('MetricsReporter', () => {
  it('writes on start, on report() and on the interval', async () => {
    const written: string[] = [];
    const reporter = new MetricsReporter({ environment: 'Demo', status: () => [{ name: 'A', ready: false }], write: (l) => written.push(l), intervalMs: 20 });
    reporter.start();
    assert.equal(written.length, 2);
    reporter.report();
    assert.equal(written.length, 4);
    await new Promise((resolve) => setTimeout(resolve, 70));
    reporter.stop();
    assert.ok(written.length >= 8);
  });
});
