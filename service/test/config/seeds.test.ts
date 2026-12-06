import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkAllowList } from '../../src/config/allowlist.js';
import { parseConfig } from '../../src/config/load.js';

const repo = (path: string): string => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const read = (path: string): string => readFileSync(repo(path), 'utf8');
const env = { secretPrefix: 'TAK-Demo-AiInfra/bots' };

const cdkJson = JSON.parse(read('cdk.json')) as {
  context: { 'dev-test': { bedrock: { region: string; agentRuntimeIds: string[] } } };
};
const testContext = (
  JSON.parse(read('config/examples/test.cdk-context.json')) as {
    context: { test: { bedrock: { region: string; agentRuntimeIds: string[] } } };
  }
).context.test;

describe('seed configs', () => {
  const demo = parseConfig(read('config/examples/demo.bots.yaml'), env);
  const test = parseConfig(read('config/examples/test.bots.yaml'), env);

  it('Demo has only RELAY, with 37 groups', () => {
    assert.equal(demo.bots.length, 1);
    const [relay] = demo.bots;
    assert.equal(relay?.botName, 'RELAY First Responder Bot');
    assert.equal(relay?.groups.length, 37);
    assert.equal(relay?.agentRuntimeArn, 'arn:aws:bedrock-agentcore:ap-southeast-2:648332710556:runtime/relay_Demo-TgZKx86ugA');
    assert.equal(demo.bots.some((b) => /sentinel/i.test(b.botName)), false);
  });
  it('both seeds turn the limits on', () => {
    for (const config of [demo, test]) {
      assert.deepEqual(config.limits, { perSenderPerMinute: 6, maxAgentCallsPerMinute: 30, maxAgentCallsPerDay: 500 });
    }
  });

  it('Demo seed is enabled with the RELAY callsign and derived secret names', () => {
    assert.deepEqual(demo.bots.map((b) => b.enabled), [true]);
    assert.deepEqual(demo.bots.map((b) => b.callsign), ['RELAY First Responder Bot']);
    assert.equal(demo.bots[0]?.passwordSecretName, 'TAK-Demo-AiInfra/bots/password/svc-ai-relay');
    assert.equal(demo.bots[0]?.certSecretName, 'TAK-Demo-AiInfra/bots/cert/svc-ai-relay');
  });

  it('Test has one RELAY bot that uses the Sydney runtime', () => {
    assert.equal(test.bots.length, 1);
    assert.equal(test.bots[0]?.region, 'ap-southeast-2');
    assert.equal(test.bots[0]?.agentRuntimeArn, 'arn:aws:bedrock-agentcore:ap-southeast-2:453572736517:runtime/relay_Demo-FoPJi1BrQX');
    assert.equal(test.bots[0]?.callsign, 'RELAY First Responder Bot');
    assert.equal(test.bots[0]?.groups.length, 37);
  });

  it('Demo passes the allow-list from cdk.json context.dev-test', () => {
    assert.deepEqual(checkAllowList(demo, cdkJson.context['dev-test'].bedrock as never), []);
  });

  it('Test passes the allow-list from test.cdk-context.json (profile test)', () => {
    assert.deepEqual(checkAllowList(test, testContext.bedrock as never), []);
  });

  it('fails when the runtime id is not listed', () => {
    const allow = { ...cdkJson.context['dev-test'].bedrock, agentRuntimeIds: ['relay_Other-AbCdEfGhIj'] };
    const violations = checkAllowList(demo, allow);
    assert.equal(violations.length, 1);
    assert.match(violations[0] ?? '', /bots\[0\]\.agentRuntimeArn.*relay_Demo-TgZKx86ugA.*agentRuntimeIds/);
  });
  it('fails when the region is not the allow-list region', () => {
    const violations = checkAllowList(demo, { region: 'us-west-2', agentRuntimeIds: ['relay_Demo-*'] });
    assert.ok(violations.some((v) => /bots\[0\]\.region/.test(v)));
  });
  it('an exact runtime id passes, and an empty list fails', () => {
    assert.deepEqual(checkAllowList(demo, { region: 'ap-southeast-2', agentRuntimeIds: ['relay_Demo-TgZKx86ugA'] }), []);
    assert.equal(checkAllowList(demo, { region: 'ap-southeast-2', agentRuntimeIds: [] }).length, 1);
    assert.equal(checkAllowList(demo, { region: 'ap-southeast-2' }).length, 1);
  });
  it('a runtime id entry ending in -* allows every runtime of that name and nothing else', async () => {
    const { runtimeIdAllowed } = await import('../../src/config/allowlist.js');
    assert.equal(runtimeIdAllowed(['relay_Demo-*'], 'relay_Demo-MqF77XD05K'), true);
    assert.equal(runtimeIdAllowed(['relay_Demo-*'], 'relay_Demo-'), false);
    assert.equal(runtimeIdAllowed(['relay_Demo-*'], 'relay_Demo2-MqF77XD05K'), false);
    assert.equal(runtimeIdAllowed(['relay_Demo-*'], 'other-MqF77XD05K'), false);
    assert.equal(runtimeIdAllowed(['relay_Demo-MqF77XD05K'], 'relay_Demo-MqF77XD05K'), true);
    assert.equal(runtimeIdAllowed(['relay_Demo-MqF77XD05K'], 'relay_Demo-AAAAAAAAAA'), false);
    assert.equal(runtimeIdAllowed([], 'relay_Demo-MqF77XD05K'), false);
  });
});
