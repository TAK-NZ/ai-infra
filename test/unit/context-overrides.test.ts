import { App } from 'aws-cdk-lib';
import {
  applyContextOverrides,
  parseContextBoolean,
  parseContextList,
  parseContextNumber
} from '../../lib/utils/context-overrides';
import { mockDemoConfig } from '../__fixtures__/mock-configs';

function appWith(context: Record<string, unknown>): App {
  return new App({ context });
}

describe('applyContextOverrides', () => {
  it('returns the base values when no override is set', () => {
    const result = applyContextOverrides(appWith({}), mockDemoConfig);
    expect(result.stackName).toBe('Demo');
    expect(result.ecs.desiredCount).toBe(1);
    expect(result.usePreBuiltImages).toBe(false);
    expect(result.bot?.imageTag).toBe('latest');
    expect(result.bedrock).toEqual(mockDemoConfig.bedrock);
  });

  it('applies scalar overrides given as CLI strings', () => {
    const result = applyContextOverrides(
      appWith({ stackName: 'Other', desiredCount: '0', usePreBuiltImages: 'true', botImageTag: 'v1', bedrockRegion: 'us-west-2' }),
      mockDemoConfig
    );
    expect(result.stackName).toBe('Other');
    expect(result.ecs.desiredCount).toBe(0);
    expect(result.usePreBuiltImages).toBe(true);
    expect(result.bot?.imageTag).toBe('v1');
    expect(result.bedrock?.region).toBe('us-west-2');
  });

  it('applies comma separated lists and lets an empty string clear a list', () => {
    const result = applyContextOverrides(
      appWith({ bedrockAgentIds: 'AAAAAAAAAA, BBBBBBBBBB', bedrockKnowledgeBaseIds: '' }),
      mockDemoConfig
    );
    expect(result.bedrock?.agentIds).toEqual(['AAAAAAAAAA', 'BBBBBBBBBB']);
    expect(result.bedrock?.knowledgeBaseIds).toEqual([]);
  });

  it('leaves the optional blocks off when no override is set', () => {
    const result = applyContextOverrides(appWith({}), mockDemoConfig);
    expect(result.provisioner?.enabled).toBeUndefined();
    expect(result.provisioner?.revision).toBeUndefined();
    expect(result.monitoring?.alarmTopicArn).toBeUndefined();
    expect(result.takServer?.hostOverride).toBeUndefined();
    expect(result.takServer?.tlsServerName).toBeUndefined();
  });

  it('applies the provisioner, monitoring and TAK Server overrides', () => {
    const result = applyContextOverrides(
      appWith({
        provisionerEnabled: 'true',
        provisionerRevision: 123456,
        provisionerAuthentikTokenSecretArn: 'arn:aws:secretsmanager:ap-southeast-2:123456789012:secret:t-AbCdEf',
        alarmTopicArn: 'arn:aws:sns:ap-southeast-2:123456789012:ops',
        takServerHostOverride: 'tak.internal.example',
        takServerTlsServerName: 'ops.demo.tak.nz',
      }),
      mockDemoConfig
    );
    expect(result.provisioner).toEqual({
      enabled: true,
      revision: '123456',
      authentikTokenSecretArn: 'arn:aws:secretsmanager:ap-southeast-2:123456789012:secret:t-AbCdEf',
    });
    expect(result.monitoring?.alarmTopicArn).toBe('arn:aws:sns:ap-southeast-2:123456789012:ops');
    expect(result.takServer).toEqual({ hostOverride: 'tak.internal.example', tlsServerName: 'ops.demo.tak.nz' });
  });
});

describe('parsers', () => {
  it('parses numbers', () => {
    expect(parseContextNumber('5')).toBe(5);
    expect(parseContextNumber(3)).toBe(3);
    expect(parseContextNumber('abc')).toBeUndefined();
    expect(parseContextNumber(undefined)).toBeUndefined();
    expect(parseContextNumber(null)).toBeUndefined();
  });

  it('parses booleans', () => {
    expect(parseContextBoolean('true')).toBe(true);
    expect(parseContextBoolean('TRUE')).toBe(true);
    expect(parseContextBoolean('false')).toBe(false);
    expect(parseContextBoolean(false)).toBe(false);
    expect(parseContextBoolean(undefined)).toBeUndefined();
    expect(parseContextBoolean(5)).toBeUndefined();
  });

  it('parses lists', () => {
    expect(parseContextList('a,b')).toEqual(['a', 'b']);
    expect(parseContextList(' a , ,b ')).toEqual(['a', 'b']);
    expect(parseContextList(['a', 'b'])).toEqual(['a', 'b']);
    expect(parseContextList('')).toEqual([]);
    expect(parseContextList(undefined)).toBeUndefined();
    expect(parseContextList(5)).toBeUndefined();
  });
});
