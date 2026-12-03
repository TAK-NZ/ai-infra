import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ConfigSource } from '../../src/config/load.js';
import { FetchAuthentikClient } from '../../src/provisioner/authentik-client.js';
import { PHYSICAL_RESOURCE_ID, onEvent, type HandlerDeps } from '../../src/provisioner/handler.js';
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
    agentId: DVZVXNLGEU
    agentAliasId: TSTALIASID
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
    const result = await onEvent({ RequestType: 'Create' }, deps);

    assert.equal(result.PhysicalResourceId, PHYSICAL_RESOURCE_ID);
    assert.deepEqual(reads, [{ bucket: 'config-bucket', key: 'ai-infra/bots.yaml' }]);
    assert.deepEqual(tokenReads, [TOKEN_ARN]);
    const summary = JSON.parse(result.Data?.summary ?? '[]') as Array<{ botName: string; created: boolean; added: string[] }>;
    assert.equal(summary[0]?.botName, 'RELAY');
    assert.equal(summary[0]?.created, true);
    assert.deepEqual(summary[0]?.added, ['Team 1']);
    const password = secrets.secrets.get('TAK-Demo-AiInfra/bots/password/svc-test')?.value ?? '';
    assert.equal(password.length, 48);
    assert.equal(result.Data?.summary.includes(password), false);
    assert.equal(result.Data?.summary.includes(authentik.token), false);
  });

  it('uses the group prefix from the environment', async () => {
    authentik.addGroup('other_Team 1');
    const result = await onEvent({ RequestType: 'Create' }, { ...deps, env: { ...deps.env, AUTHENTIK_GROUP_PREFIX: 'other_' } });
    const summary = JSON.parse(result.Data?.summary ?? '[]') as Array<{ added: string[]; missingGroups: string[] }>;
    assert.deepEqual(summary[0]?.added, ['Team 1']);
    assert.deepEqual(summary[0]?.missingGroups, []);
  });
  it('Update run after Create makes no create, set_password or add_user call', async () => {
    await onEvent({ RequestType: 'Create' }, deps);
    authentik.requests.length = 0;

    const result = await onEvent({ RequestType: 'Update', PhysicalResourceId: PHYSICAL_RESOURCE_ID }, deps);

    assert.equal(result.PhysicalResourceId, PHYSICAL_RESOURCE_ID);
    assert.equal(authentik.requests.filter((r) => r.method !== 'GET').length, 0);
  });

  it('Delete returns at once and calls nothing', async () => {
    const result = await onEvent({ RequestType: 'Delete', PhysicalResourceId: PHYSICAL_RESOURCE_ID }, { ...deps, env: {} });

    assert.deepEqual(result, { PhysicalResourceId: PHYSICAL_RESOURCE_ID });
    assert.equal(reads.length, 0);
    assert.equal(tokenReads.length, 0);
    assert.equal(authentik.requests.length, 0);
    assert.equal(secrets.calls.length, 0);
  });

  it('fails on an invalid config before the token is read', async () => {
    configText = 'bots: []';
    await assert.rejects(onEvent({ RequestType: 'Create' }, deps), /Invalid bot config/);
    assert.equal(tokenReads.length, 0);
    assert.equal(authentik.requests.length, 0);
  });

  it('fails when a required variable is missing', async () => {
    const env = { ...deps.env };
    delete env.AUTHENTIK_URL;
    await assert.rejects(onEvent({ RequestType: 'Create' }, { ...deps, env }), /AUTHENTIK_URL/);
  });

  it('fails the run when a bot is refused', async () => {
    authentik.addUser('svc-test', {});
    await assert.rejects(onEvent({ RequestType: 'Create' }, deps), /takeover refused/);
  });
});
