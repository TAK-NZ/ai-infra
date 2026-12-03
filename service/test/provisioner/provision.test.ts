import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ResolvedConfig } from '../../src/config/load.js';
import { FetchAuthentikClient, type AuthentikClient } from '../../src/provisioner/authentik-client.js';
import { ProvisionError, provision } from '../../src/provisioner/provision.js';
import { generatePassword } from '../../src/provisioner/secret-store.js';
import { makeBot } from '../helpers/bots.js';
import { FakeAuthentik, MemorySecretStore } from '../helpers/fake-authentik.js';

const PASSWORD_SECRET = 'TAK-Demo-AiInfra/bots/password/svc-test';

function configOf(...bots: ReturnType<typeof makeBot>[]): ResolvedConfig {
  return { bots };
}

describe('provision', () => {
  let authentik: FakeAuthentik;
  let secrets: MemorySecretStore;
  let sleeps: number[];
  let client: AuthentikClient;

  beforeEach(async () => {
    authentik = new FakeAuthentik();
    await authentik.start();
    secrets = new MemorySecretStore();
    sleeps = [];
    client = new FetchAuthentikClient(authentik.url, authentik.token, {
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
  });
  afterEach(async () => {
    await authentik.stop();
  });

  const run = (config: ResolvedConfig, api: AuthentikClient = client) =>
    provision(config, { authentik: api, secrets, kmsKeyId: 'arn:aws:kms:ap-southeast-2:123456789012:key/abc' });

  it('first run creates the account, the password secret and the memberships', async () => {
    authentik.addGroup('tak_Team 1');
    authentik.addGroup('tak_Team 2');
    const [summary] = await run(configOf(makeBot({ groups: ['Team 1', 'Team 2'] })));

    assert.deepEqual(summary, {
      botName: 'RELAY',
      serviceAccount: 'svc-test',
      created: true,
      passwordSet: true,
      added: ['Team 1', 'Team 2'],
      alreadyMember: [],
      missingGroups: [],
    });

    const user = authentik.users.find((u) => u.username === 'svc-test');
    assert.equal(user?.type, 'service_account');
    assert.deepEqual(user?.attributes, { managed_by: 'ai-infra', ai_infra_bot: 'RELAY' });
    assert.equal(user?.groups.length, 2);

    const secret = secrets.secrets.get(PASSWORD_SECRET);
    assert.equal(secret?.value.length, 48);
    assert.equal(secret?.tags.passwordApplied, 'true');
    assert.equal(secret?.kmsKeyId, 'arn:aws:kms:ap-southeast-2:123456789012:key/abc');
    assert.equal(user?.password, secret?.value);
    assert.equal(JSON.stringify(summary).includes(secret?.value ?? 'x'), false);
  });

  it('second run changes nothing: no create, no set_password, no add_user', async () => {
    authentik.addGroup('tak_Team 1');
    await run(configOf(makeBot()));
    const passwordBefore = secrets.secrets.get(PASSWORD_SECRET)?.value;
    authentik.requests.length = 0;
    secrets.calls.length = 0;

    const [summary] = await run(configOf(makeBot()));

    assert.equal(summary?.created, false);
    assert.equal(summary?.passwordSet, false);
    assert.deepEqual(summary?.added, []);
    assert.deepEqual(summary?.alreadyMember, ['Team 1']);
    assert.equal(authentik.requests.filter((r) => r.method !== 'GET').length, 0);
    assert.equal(secrets.secrets.get(PASSWORD_SECRET)?.value, passwordBefore);
    assert.deepEqual(secrets.calls, [`get ${PASSWORD_SECRET}`]);
  });

  it('resumes after a crash that left the secret behind without regenerating the password', async () => {
    authentik.addGroup('tak_Team 1');
    const failOnce: AuthentikClient = {
      findUser: (u) => client.findUser(u),
      createServiceAccount: (u, n, a) => client.createServiceAccount(u, n, a),
      findGroup: (n) => client.findGroup(n),
      addUserToGroup: (g, u) => client.addUserToGroup(g, u),
      setPassword: async () => {
        throw new Error('connection reset');
      },
    };
    await assert.rejects(run(configOf(makeBot()), failOnce), (error: unknown) => {
      assert.ok(error instanceof ProvisionError);
      assert.match(error.summaries[0]?.error ?? '', /connection reset/);
      return true;
    });
    const generated = secrets.secrets.get(PASSWORD_SECRET);
    assert.equal(generated?.tags.passwordApplied, 'false');
    assert.equal(authentik.users[0]?.password, undefined);

    const [summary] = await run(configOf(makeBot()));

    assert.equal(summary?.created, false);
    assert.equal(summary?.passwordSet, true);
    assert.equal(authentik.users[0]?.password, generated?.value);
    assert.equal(secrets.secrets.get(PASSWORD_SECRET)?.value, generated?.value);
    assert.equal(secrets.secrets.get(PASSWORD_SECRET)?.tags.passwordApplied, 'true');
    assert.equal(secrets.calls.filter((c) => c.startsWith('create')).length, 1);
  });

  it('resumes when the crash came after the password was set but before the tag update', async () => {
    await run(configOf(makeBot()));
    const user = authentik.users[0];
    assert.ok(user);
    // Simulate the crash between set_password and the tag update
    const secret = secrets.secrets.get(PASSWORD_SECRET);
    assert.ok(secret);
    secret.tags.passwordApplied = 'false';
    authentik.requests.length = 0;

    const [summary] = await run(configOf(makeBot()));

    assert.equal(summary?.passwordSet, true);
    assert.equal(user.password, secret.value);
    assert.equal(secret.tags.passwordApplied, 'true');
    assert.equal(authentik.calls('POST', /^\/api\/v3\/core\/users\/$/).length, 0);
  });

  it('never overwrites an applied password secret', async () => {
    authentik.addUser('svc-test', { managed_by: 'ai-infra' });
    await secrets.create(PASSWORD_SECRET, 'operator-chosen-password', { passwordApplied: 'true' }, undefined);
    authentik.requests.length = 0;

    const [summary] = await run(configOf(makeBot()));

    assert.equal(summary?.passwordSet, false);
    assert.equal(secrets.secrets.get(PASSWORD_SECRET)?.value, 'operator-chosen-password');
    assert.equal(authentik.calls('POST', /set_password/).length, 0);
  });

  it('refuses an existing account without managed_by and leaves its groups alone', async () => {
    const group = authentik.addGroup('tak_Team 1');
    const other = authentik.addGroup('Other');
    authentik.addUser('svc-test', { owner: 'someone' }, [other.pk]);

    await assert.rejects(run(configOf(makeBot())), (error: unknown) => {
      assert.ok(error instanceof ProvisionError);
      assert.match(error.summaries[0]?.error ?? '', /takeover refused/);
      return true;
    });

    assert.deepEqual(authentik.users[0]?.groups, [other.pk]);
    assert.equal(authentik.users[0]?.groups.includes(group.pk), false);
    assert.equal(authentik.requests.filter((r) => r.method !== 'GET').length, 0);
    assert.equal(secrets.secrets.size, 0);
  });

  it('keeps going after one bot fails and still reports every bot', async () => {
    authentik.addGroup('tak_Team 1');
    authentik.addUser('svc-taken', {});
    const good = makeBot({ botName: 'GOOD', serviceAccount: 'svc-good', passwordSecretName: 'TAK-Demo-AiInfra/bots/password/svc-good' });
    const bad = makeBot({ botName: 'BAD', serviceAccount: 'svc-taken', passwordSecretName: 'TAK-Demo-AiInfra/bots/password/svc-taken' });

    await assert.rejects(run(configOf(bad, good)), (error: unknown) => {
      assert.ok(error instanceof ProvisionError);
      assert.deepEqual(
        error.summaries.map((s) => [s.botName, s.error === undefined]),
        [['BAD', false], ['GOOD', true]],
      );
      return true;
    });
    assert.ok(authentik.users.find((u) => u.username === 'svc-good'));
  });

  it('adds only: existing members stay and the log has no remove_user, DELETE or PATCH', async () => {
    const team1 = authentik.addGroup('tak_Team 1');
    const team2 = authentik.addGroup('tak_Team 2');
    const extra = authentik.addGroup('Not In Config');
    const user = authentik.addUser('svc-test', { managed_by: 'ai-infra' }, [team1.pk, extra.pk]);
    await secrets.create(PASSWORD_SECRET, 'pw', { passwordApplied: 'true' }, undefined);

    const [summary] = await run(configOf(makeBot({ groups: ['Team 1', 'Team 2'] })));

    assert.deepEqual(summary?.alreadyMember, ['Team 1']);
    assert.deepEqual(summary?.added, ['Team 2']);
    assert.deepEqual([...user.groups].sort(), [team1.pk, team2.pk, extra.pk].sort());
    for (const request of authentik.requests) {
      assert.ok(['GET', 'POST'].includes(request.method), `unexpected ${request.method} ${request.path}`);
      assert.doesNotMatch(request.path, /remove_user/);
    }
    assert.equal(authentik.calls('POST', /add_user/).length, 1);
  });

  it('reports a missing group and does not fail the run', async () => {
    authentik.addGroup('tak_Team 1');
    const [summary] = await run(configOf(makeBot({ groups: ['Team 1', 'No Such Group'] })));
    assert.deepEqual(summary?.missingGroups, ['No Such Group']);
    assert.deepEqual(summary?.added, ['Team 1']);
    assert.equal(summary?.error, undefined);
  });

  it('looks up the prefixed Authentik name and reports the configured name', async () => {
    authentik.addGroup('Team 1');
    const prefixed = authentik.addGroup('tak_Team 1');
    const [summary] = await run(configOf(makeBot({ groups: ['Team 1'] })));
    assert.deepEqual(summary?.added, ['Team 1']);
    assert.deepEqual(authentik.users[0]?.groups, [prefixed.pk]);
    assert.deepEqual(authentik.calls('GET', /\/core\/groups\/$/).map((r) => decodeURIComponent(r.query)), ['?name=tak_Team 1']);
  });
  it('uses the group prefix it is given, and none when it is empty', async () => {
    const custom = authentik.addGroup('x_Team 1');
    const plain = authentik.addGroup('Team 2');
    const config = configOf(makeBot({ groups: ['Team 1'] }));
    await provision(config, { authentik: client, secrets, groupPrefix: 'x_' });
    assert.deepEqual(authentik.users[0]?.groups, [custom.pk]);
    await provision(configOf(makeBot({ groups: ['Team 2'] })), { authentik: client, secrets, groupPrefix: '' });
    assert.deepEqual([...(authentik.users[0]?.groups ?? [])].sort(), [custom.pk, plain.pk].sort());
  });
  it('matches users and groups exactly even when the server returns partial matches', async () => {
    const team = authentik.addGroup('tak_Team 1');
    authentik.addGroup('tak_Team 10');
    authentik.addUser('svc-test-2', { managed_by: 'ai-infra' });

    const [summary] = await run(configOf(makeBot({ groups: ['Team 1'] })));

    assert.equal(summary?.created, true);
    assert.deepEqual(authentik.users.find((u) => u.username === 'svc-test')?.groups, [team.pk]);
  });

  it('skips bots with enabled false', async () => {
    const summaries = await run(configOf(makeBot({ enabled: false })));
    assert.deepEqual(summaries, []);
    assert.equal(authentik.requests.length, 0);
    assert.equal(secrets.calls.length, 0);
  });

  it('retries a 429 and honours Retry-After', async () => {
    authentik.inject('GET', /\/core\/users\/$/, 429, 2, '3');
    await run(configOf(makeBot({ groups: ['Team 1'] })));
    assert.deepEqual(sleeps.slice(0, 2), [3000, 3000]);
    assert.equal(authentik.calls('GET', /\/core\/users\/$/).length, 3);
  });

  it('retries a 503 with backoff and gives up after five attempts', async () => {
    authentik.inject('GET', /\/core\/users\/$/, 503, 10);
    await assert.rejects(run(configOf(makeBot())), /status 503/);
    assert.equal(authentik.calls('GET', /\/core\/users\/$/).length, 5);
    assert.deepEqual(sleeps, [500, 1000, 2000, 4000]);
  });

  it('does not retry a 400 and does not put the password into the error', async () => {
    authentik.inject('POST', /set_password/, 400, 1);
    await assert.rejects(run(configOf(makeBot())), (error: unknown) => {
      assert.ok(error instanceof ProvisionError);
      const password = secrets.secrets.get(PASSWORD_SECRET)?.value ?? '';
      assert.equal(error.message.includes(password), false);
      assert.match(error.message, /status 400/);
      return true;
    });
    assert.equal(authentik.calls('POST', /set_password/).length, 1);
  });

  it('sends the bearer token on every request and rejects a wrong token', async () => {
    const wrong = new FetchAuthentikClient(authentik.url, 'wrong', { sleep: async () => {} });
    await assert.rejects(wrong.findUser('x'), /status 401/);
    await client.findUser('x');
    assert.ok(authentik.requests.every((r) => r.authorization !== undefined));
  });
});

describe('generatePassword', () => {
  it('returns 48 characters and differs between calls', () => {
    const a = generatePassword();
    const b = generatePassword();
    assert.equal(a.length, 48);
    assert.match(a, /^[A-Za-z0-9_-]{48}$/);
    assert.notEqual(a, b);
  });
});
