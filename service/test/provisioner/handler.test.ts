import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ConfigSource } from '../../src/config/load.js';
import { FetchAuthentikClient } from '../../src/provisioner/authentik-client.js';
import { MAX_SUMMARY_BYTES, PHYSICAL_RESOURCE_ID, createOnEvent, handleEvent, responseSummary, type HandlerDeps } from '../../src/provisioner/handler.js';
import type { BotSummary } from '../../src/provisioner/provision.js';
import { FakeAuthentik, MemorySecretStore } from '../helpers/fake-authentik.js';

const YAML_TEXT = `
bots:
  - botName: RELAY
    enabled: true
    latitude: -41.2865
    longitude: 174.7762
    groups: [Team 1]
    groupName: Purple
    role: HQ
    cotType: a-f-G-U-C-I
    region: ap-southeast-2
    agentRuntimeArn: arn:aws:bedrock-agentcore:ap-southeast-2:123456789012:runtime/relay_Test-AbCdEfGhIj
    serviceAccount: svc-test
`;

const TOKEN_ARN = 'arn:aws:secretsmanager:ap-southeast-2:123456789012:secret:token-AbCdEf';

describe('provisioner handler', () => {
  let authentik: FakeAuthentik;
  let secrets: MemorySecretStore;
  let reads: Array<{ bucket: string; key: string }>;
  let tokenReads: string[];
  let configText: string;
  let deps: HandlerDeps;

  beforeEach(async () => {
    authentik = new FakeAuthentik();
    await authentik.start();
    authentik.addGroup('tak_Team 1');
    secrets = new MemorySecretStore();
    reads = [];
    tokenReads = [];
    configText = YAML_TEXT;
    const configSource: ConfigSource = {
      get: async (bucket, key) => {
        reads.push({ bucket, key });
        return configText;
      },
    };
    deps = {
      env: {
        CONFIG_BUCKET: 'config-bucket',
        CONFIG_KEY: 'ai-infra/bots.yaml',
        SECRET_PREFIX: 'TAK-Demo-AiInfra/bots',
        AUTHENTIK_URL: authentik.url,
        AUTHENTIK_TOKEN_SECRET_ARN: TOKEN_ARN,
        KMS_KEY_ARN: 'arn:aws:kms:ap-southeast-2:123456789012:key/abc',
      },
      configSource,
      secrets,
      readToken: async (arn) => {
        tokenReads.push(arn);
        return authentik.token;
      },
      createAuthentik: (url, token) => new FetchAuthentikClient(url, token, { sleep: async () => {} }),
      log: () => {},
    };
  });
  afterEach(async () => {
    await authentik.stop();
  });

  it('Create loads the config, reads the token and returns the summary without secrets', async () => {
    const result = await handleEvent({ RequestType: 'Create' }, deps);

    assert.equal(result.PhysicalResourceId, PHYSICAL_RESOURCE_ID);
    assert.deepEqual(reads, [{ bucket: 'config-bucket', key: 'ai-infra/bots.yaml' }]);
    assert.deepEqual(tokenReads, [TOKEN_ARN]);
    const summary = JSON.parse(result.Data?.summary ?? '[]') as Array<{ botName: string; created: boolean; added: number }>;
    assert.equal(summary[0]?.botName, 'RELAY');
    assert.equal(summary[0]?.created, true);
    assert.equal(summary[0]?.added, 1);
    assert.equal(result.Data?.summary.includes('Team 1'), false);
    const password = secrets.secrets.get('TAK-Demo-AiInfra/bots/password/svc-test')?.value ?? '';
    assert.equal(password.length, 48);
    assert.equal(result.Data?.summary.includes(password), false);
    assert.equal(result.Data?.summary.includes(authentik.token), false);
  });

  it('the Lambda entry point ignores the context argument the runtime passes as second argument', async () => {
    const lambdaEntry = createOnEvent(() => deps) as unknown as (event: unknown, context: unknown) => ReturnType<typeof handleEvent>;
    const result = await lambdaEntry({ RequestType: 'Create' }, { awsRequestId: 'abc', functionName: 'fn', getRemainingTimeInMillis: () => 1000 });
    assert.equal(result.PhysicalResourceId, PHYSICAL_RESOURCE_ID);
    assert.deepEqual(reads, [{ bucket: 'config-bucket', key: 'ai-infra/bots.yaml' }]);
  });
  it('uses the group prefix from the environment', async () => {
    authentik.addGroup('other_Team 1');
    const result = await handleEvent({ RequestType: 'Create' }, { ...deps, env: { ...deps.env, AUTHENTIK_GROUP_PREFIX: 'other_' } });
    const summary = JSON.parse(result.Data?.summary ?? '[]') as Array<{ added: number; missingGroups: number }>;
    assert.equal(summary[0]?.added, 1);
    assert.equal(summary[0]?.missingGroups, 0);
  });
  it('Update run after Create makes no create, set_password or add_user call', async () => {
    await handleEvent({ RequestType: 'Create' }, deps);
    authentik.requests.length = 0;

    const result = await handleEvent({ RequestType: 'Update', PhysicalResourceId: PHYSICAL_RESOURCE_ID }, deps);

    assert.equal(result.PhysicalResourceId, PHYSICAL_RESOURCE_ID);
    assert.equal(authentik.requests.filter((r) => r.method !== 'GET').length, 0);
  });

  it('Delete returns at once and calls nothing', async () => {
    const result = await handleEvent({ RequestType: 'Delete', PhysicalResourceId: PHYSICAL_RESOURCE_ID }, { ...deps, env: {} });

    assert.deepEqual(result, { PhysicalResourceId: PHYSICAL_RESOURCE_ID });
    assert.equal(reads.length, 0);
    assert.equal(tokenReads.length, 0);
    assert.equal(authentik.requests.length, 0);
    assert.equal(secrets.calls.length, 0);
  });

  it('fails on an invalid config before the token is read', async () => {
    configText = 'bots: []';
    await assert.rejects(handleEvent({ RequestType: 'Create' }, deps), /Invalid bot config/);
    assert.equal(tokenReads.length, 0);
    assert.equal(authentik.requests.length, 0);
  });

  it('fails when a required variable is missing', async () => {
    const env = { ...deps.env };
    delete env.AUTHENTIK_URL;
    await assert.rejects(handleEvent({ RequestType: 'Create' }, { ...deps, env }), /AUTHENTIK_URL/);
  });

  it('fails the run when a bot is refused', async () => {
    authentik.addUser('svc-test', {});
    await assert.rejects(handleEvent({ RequestType: 'Create' }, deps), /takeover refused/);
  });
});

describe('responseSummary', () => {
  const bot = (index: number, groups: number): BotSummary => ({
    botName: `Bot number ${index}`,
    serviceAccount: `svc-${index}`,
    created: false,
    passwordSet: false,
    added: Array.from({ length: groups }, (_, i) => `Response - Region ${i}`),
    alreadyMember: [],
    missingGroups: [],
  });
  it('stays far below the 4096 byte CloudFormation limit for 37 groups on two bots', () => {
    const text = responseSummary([bot(1, 37), bot(2, 1)]);
    assert.ok(Buffer.byteLength(text) < 600);
    assert.equal(text.includes('Response - Region'), false);
  });
  it('drops to totals when the per-bot counts are too large', () => {
    const summaries = Array.from({ length: 60 }, (_, i) => bot(i, 3));
    const text = responseSummary(summaries);
    assert.ok(Buffer.byteLength(text) <= MAX_SUMMARY_BYTES);
    const totals = JSON.parse(text) as { bots: number; added: number };
    assert.equal(totals.bots, 60);
    assert.equal(totals.added, 180);
  });
  it('keeps the error text of a failed bot short', () => {
    const failed: BotSummary = { ...bot(1, 0), error: 'x'.repeat(5000) };
    assert.ok(Buffer.byteLength(responseSummary([failed])) < 400);
  });
});
