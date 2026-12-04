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
  context: { 'dev-test': { bedrock: { region: string; agentIds: string[]; knowledgeBaseIds: string[] } } };
};
const testContext = (
  JSON.parse(read('config/examples/test.cdk-context.json')) as {
    context: { test: { bedrock: { region: string; agentIds: string[]; knowledgeBaseIds: string[] } } };
  }
).context.test;

describe('seed configs', () => {
  const demo = parseConfig(read('config/examples/demo.bots.yaml'), env);
  const test = parseConfig(read('config/examples/test.bots.yaml'), env);

  it('Demo has RELAY with 37 groups and SENTINEL with Teams - NZDF', () => {
    assert.equal(demo.bots.length, 2);
    const [relay, sentinel] = demo.bots;
    assert.equal(relay?.botName, 'RELAY First Responder Bot');
    assert.equal(relay?.groups.length, 37);
    assert.equal(relay?.agentId, 'DVZVXNLGEU');
    assert.deepEqual(relay?.allKnowledgeBaseIds, ['2FJXYNTYOF']);
    assert.equal(sentinel?.botName, 'NZDF SENTINEL Bot');
    assert.deepEqual(sentinel?.groups, ['Teams - NZDF']);
    assert.deepEqual(sentinel?.allKnowledgeBaseIds, ['CQMFKJIFTY', '2FJXYNTYOF']);
  });

  it('Demo seed is disabled with distinct callsigns and derived secret names', () => {
    assert.deepEqual(demo.bots.map((b) => b.enabled), [false, false]);
    assert.deepEqual(demo.bots.map((b) => b.callsign), ['RELAY-2', 'SENTINEL-2']);
    assert.equal(demo.bots[0]?.passwordSecretName, 'TAK-Demo-AiInfra/bots/password/svc-ai-relay');
    assert.equal(demo.bots[1]?.certSecretName, 'TAK-Demo-AiInfra/bots/cert/svc-ai-sentinel');
  });

  it('Test has one RELAY bot that uses the Sydney agent through the live alias', () => {
    assert.equal(test.bots.length, 1);
    assert.equal(test.bots[0]?.region, 'ap-southeast-2');
    assert.equal(test.bots[0]?.agentId, 'LFJGHQCKJS');
    assert.equal(test.bots[0]?.agentAliasId, 'RBQPV4MOM7');
    assert.deepEqual(test.bots[0]?.allKnowledgeBaseIds, ['YODVLOMG5K']);
    assert.equal(test.bots[0]?.groups.length, 37);
  });

  it('the isolated Test config enables one bot in AI-Test and passes the allow-list', () => {
    const isolated = parseConfig(read('config/examples/test-isolated.bots.yaml'), env);
    assert.equal(isolated.bots.length, 1);
    assert.equal(isolated.bots[0]?.enabled, true);
    assert.deepEqual(isolated.bots[0]?.groups, ['AI-Test']);
    assert.equal(isolated.bots[0]?.callsign, 'RELAY-2');
    assert.equal(isolated.bots[0]?.agentId, test.bots[0]?.agentId);
    assert.deepEqual(checkAllowList(isolated, testContext.bedrock as never), []);
  });
  it('Demo passes the allow-list from cdk.json context.dev-test', () => {
    assert.deepEqual(checkAllowList(demo, cdkJson.context['dev-test'].bedrock as never), []);
  });

  it('Test passes the allow-list from test.cdk-context.json (profile test)', () => {
    assert.deepEqual(checkAllowList(test, testContext.bedrock as never), []);
  });

  it('fails when an agent id is not listed', () => {
    const allow = { ...cdkJson.context['dev-test'].bedrock, agentIds: ['DVZVXNLGEU'] };
    const violations = checkAllowList(demo, allow);
    assert.equal(violations.length, 1);
    assert.match(violations[0] ?? '', /bots\[1\]\.agentId.*1I0ZNUIYMJ/);
  });

  it('fails when a knowledge base id or the region is not listed', () => {
    const allow = { region: 'us-west-2', agentIds: ['DVZVXNLGEU', '1I0ZNUIYMJ'], knowledgeBaseIds: ['2FJXYNTYOF'] };
    const violations = checkAllowList(demo, allow);
    assert.ok(violations.some((v) => /bots\[1\]\.knowledgeBaseIds.*CQMFKJIFTY/.test(v)));
    assert.ok(violations.some((v) => /bots\[0\]\.region/.test(v)));
  });
});
