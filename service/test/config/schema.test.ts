import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ConfigError, parseConfig, loadConfigFromS3, type ConfigSource, type ResolvedConfig } from '../../src/config/load.js';

const env = { secretPrefix: 'TAK-Demo-AiInfra/bots' };

function botYaml(extra = '', overrides: Record<string, string> = {}): string {
  const base: Record<string, string> = {
    botName: '"Bot One"',
    latitude: '-41.2',
    longitude: '174.7',
    groups: '["Group A"]',
    groupName: 'Purple',
    role: 'HQ',
    cotType: 'a-f-G-I-G',
    region: 'ap-southeast-2',
    agentId: 'DVZVXNLGEU',
    agentAliasId: 'TSTALIASID',
    serviceAccount: 'svc-ai-one',
    ...overrides,
  };
  const lines = Object.entries(base).filter(([, v]) => v !== '').map(([k, v]) => `    ${k}: ${v}`);
  return `bots:\n  -\n${lines.join('\n')}\n${extra}`;
}

function violationsOf(yaml: string): string[] {
  try {
    parseConfig(yaml, env);
  } catch (error) {
    assert.ok(error instanceof ConfigError);
    return error.violations;
  }
  assert.fail('expected a ConfigError');
}

describe('config schema', () => {
  it('accepts a minimal bot and fills defaults', () => {
    const config = parseConfig(botYaml(), env);
    const bot = config.bots[0];
    assert.equal(bot?.callsign, 'Bot One');
    assert.equal(bot?.enabled, false);
    assert.equal(bot?.passwordSecretName, 'TAK-Demo-AiInfra/bots/password/svc-ai-one');
    assert.equal(bot?.certSecretName, 'TAK-Demo-AiInfra/bots/cert/svc-ai-one');
    assert.deepEqual(bot?.allKnowledgeBaseIds, []);
  });

  it('leaves limits undefined when unset and keeps them when set', () => {
    assert.equal(parseConfig(botYaml(), env).limits, undefined);
    const limited: ResolvedConfig = parseConfig(`limits:\n  perSenderPerMinute: 5\n${botYaml()}`, env);
    assert.equal(limited.limits?.maxAgentCallsPerDay, undefined);
    assert.deepEqual(limited.limits, { perSenderPerMinute: 5 });
  });

  it('keeps enabled true when set', () => {
    assert.equal(parseConfig(botYaml('', { enabled: 'true' }), env).bots[0]?.enabled, true);
  });

  it('rejects a typo\'d key and names its path', () => {
    const violations = violationsOf(botYaml('', { agentIdd: 'DVZVXNLGEU' }));
    assert.ok(violations.some((v) => v.startsWith('bots[0].agentIdd')), violations.join('\n'));
  });

  it('rejects an unknown top-level key', () => {
    assert.ok(violationsOf(`bogus: 1\n${botYaml()}`).some((v) => v.startsWith('bogus')));
  });

  it('rejects empty groups', () => {
    const violations = violationsOf(botYaml('', { groups: '[]' }));
    assert.ok(violations.some((v) => v.startsWith('bots[0].groups')), violations.join('\n'));
  });

  it('rejects the shared anonymous group as a configured group', () => {
    const violations = violationsOf(botYaml('', { groups: '["Group A", "__ANON__"]' }));
    assert.ok(violations.some((v) => v.startsWith('bots[0].groups') && v.includes('__ANON__')), violations.join('\n'));
  });
  it('rejects an empty bots list', () => {
    assert.ok(violationsOf('bots: []\n').some((v) => v.startsWith('bots')));
  });

  it('rejects a duplicate callsign', () => {
    const second = botYaml('', { botName: '"Bot Two"', callsign: '"Bot One"', serviceAccount: 'svc-ai-two' })
      .replace('bots:\n', '');
    const violations = violationsOf(botYaml() + second);
    assert.ok(violations.some((v) => v.startsWith('bots[1].callsign') && v.includes('duplicates bots[0]')), violations.join('\n'));
  });

  it('rejects a duplicate serviceAccount', () => {
    const second = botYaml('', { botName: '"Bot Two"' }).replace('bots:\n', '');
    const violations = violationsOf(botYaml() + second);
    assert.ok(violations.some((v) => v.startsWith('bots[1].serviceAccount')), violations.join('\n'));
  });

  it('rejects a service account that starts with etl-', () => {
    const violations = violationsOf(botYaml('', { serviceAccount: 'etl-bot' }));
    assert.ok(violations.some((v) => v.startsWith('bots[0].serviceAccount')), violations.join('\n'));
  });

  it('rejects secret names outside the prefix', () => {
    const violations = violationsOf(
      botYaml('', { passwordSecretName: 'other/password/x', certSecretName: 'TAK-Demo-AiInfra/bots/password/x' }),
    );
    assert.ok(violations.some((v) => v.startsWith('bots[0].passwordSecretName')));
    assert.ok(violations.some((v) => v.startsWith('bots[0].certSecretName')));
  });

  it('accepts explicit secret names inside the prefix', () => {
    const config = parseConfig(
      botYaml('', {
        passwordSecretName: 'TAK-Demo-AiInfra/bots/password/custom',
        certSecretName: 'TAK-Demo-AiInfra/bots/cert/custom',
      }),
      env,
    );
    assert.equal(config.bots[0]?.passwordSecretName, 'TAK-Demo-AiInfra/bots/password/custom');
  });

  it('rejects both knowledgeBaseId and knowledgeBaseIds', () => {
    const violations = violationsOf(
      botYaml('', { knowledgeBaseId: 'AAAAAAAAAA', knowledgeBaseIds: '[BBBBBBBBBB]' }),
    );
    assert.ok(violations.some((v) => v.startsWith('bots[0]') && v.includes('at most one')));
  });

  it('rejects a bad agent id and out-of-range knowledgeBaseResults', () => {
    const violations = violationsOf(botYaml('', { agentId: 'nope', knowledgeBaseResults: '101' }));
    assert.ok(violations.some((v) => v.startsWith('bots[0].agentId')));
    assert.ok(violations.some((v) => v.startsWith('bots[0].knowledgeBaseResults')));
  });

  it('lists every violation, not only the first', () => {
    const violations = violationsOf(botYaml('', { groups: '[]', agentId: 'nope', serviceAccount: 'etl-x' }));
    assert.ok(violations.length >= 3);
  });

  it('reports invalid YAML', () => {
    assert.ok(violationsOf('bots: [unclosed').some((v) => v.includes('not valid YAML')));
  });

  it('loads through a ConfigSource', async () => {
    const calls: string[] = [];
    const source: ConfigSource = {
      get: async (bucket, key) => {
        calls.push(`${bucket}/${key}`);
        return botYaml();
      },
    };
    const config = await loadConfigFromS3(source, 'my-bucket', 'ai-infra/bots.yaml', env);
    assert.equal(config.bots.length, 1);
    assert.deepEqual(calls, ['my-bucket/ai-infra/bots.yaml']);
  });

  describe('agent type', () => {
    const arn = 'arn:aws:bedrock-agentcore:ap-southeast-2:453572736517:runtime/relay_Demo-MqF77XD05K';

    it('defaults to classic and keeps existing files valid', () => {
      assert.equal(parseConfig(botYaml(), env).bots[0]?.agentType, 'classic');
    });

    it('a classic bot needs the agent id and the alias', () => {
      const violations = violationsOf(botYaml('', { agentId: '', agentAliasId: '' }));
      assert.ok(violations.some((v) => v.startsWith('bots[0].agentId') && /classic/.test(v)), violations.join('\n'));
      assert.ok(violations.some((v) => v.startsWith('bots[0].agentAliasId')), violations.join('\n'));
    });

    it('an agentcore bot needs only the runtime ARN', () => {
      const bot = parseConfig(botYaml('', { agentType: 'agentcore', agentId: '', agentAliasId: '', agentRuntimeArn: arn }), env).bots[0];
      assert.equal(bot?.agentType, 'agentcore');
      assert.equal(bot?.agentRuntimeArn, arn);
    });

    it('an agentcore bot without a runtime ARN is rejected', () => {
      const violations = violationsOf(botYaml('', { agentType: 'agentcore' }));
      assert.ok(violations.some((v) => v.startsWith('bots[0].agentRuntimeArn') && /agentcore/.test(v)), violations.join('\n'));
    });

    it('both agents can be configured, and agentType picks one', () => {
      const bot = parseConfig(botYaml('', { agentType: 'agentcore', agentRuntimeArn: arn }), env).bots[0];
      assert.equal(bot?.agentType, 'agentcore');
      assert.equal(bot?.agentId, 'DVZVXNLGEU');
    });

    it('rejects an unknown type, a malformed ARN and a runtime in another region', () => {
      assert.ok(violationsOf(botYaml('', { agentType: 'strands' })).some((v) => v.startsWith('bots[0].agentType')));
      assert.ok(violationsOf(botYaml('', { agentType: 'agentcore', agentRuntimeArn: 'arn:aws:s3:::bucket' })).some((v) => v.startsWith('bots[0].agentRuntimeArn')));
      const other = arn.replace('ap-southeast-2', 'us-west-2');
      assert.ok(violationsOf(botYaml('', { agentType: 'agentcore', agentRuntimeArn: other })).some((v) => /region of the runtime/.test(v)));
    });
  });
});
