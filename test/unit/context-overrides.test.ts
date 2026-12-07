import { App } from 'aws-cdk-lib';
import {
  applyContextOverrides,
  parseContextBoolean,
  parseContextList,
  parseContextNumber
} from '../../lib/utils/context-overrides';
import { mockDemoConfig, mockProdConfig } from '../__fixtures__/mock-configs';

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
      appWith({ bedrockAgentRuntimeIds: 'relay_A-AbCdEfGhIj, relay_B-*' }),
      mockDemoConfig
    );
    expect(result.bedrock?.agentRuntimeIds).toEqual(['relay_A-AbCdEfGhIj', 'relay_B-*']);
    expect(applyContextOverrides(appWith({ bedrockAgentRuntimeIds: '' }), mockDemoConfig).bedrock?.agentRuntimeIds).toEqual([]);
  });

  it('leaves the optional blocks off when no override is set', () => {
    const result = applyContextOverrides(appWith({}), mockDemoConfig);
    expect(result.provisioner?.enabled).toBeUndefined();
    expect(result.provisioner?.revision).toBeUndefined();
    expect(result.monitoring?.alarmTopicArn).toBeUndefined();
    expect(result.monitoring?.alarmEmail).toBeUndefined();
    expect(result.takServer?.hostOverride).toBeUndefined();
    expect(result.takServer?.tlsServerName).toBeUndefined();
  });

  it('treats an empty takServerTlsServerName as unset, as an unset workflow variable expands to an empty string', () => {
    expect(applyContextOverrides(appWith({ takServerTlsServerName: '' }), mockDemoConfig).takServer?.tlsServerName).toBeUndefined();
    expect(applyContextOverrides(appWith({ takServerTlsServerName: 'takserver' }), mockDemoConfig).takServer?.tlsServerName).toBe('takserver');
  });
  it('treats an empty alarmEmail as unset, as an unset workflow variable expands to an empty string', () => {
    for (const empty of ['', '  ']) {
      expect(applyContextOverrides(appWith({ alarmEmail: empty }), mockDemoConfig).monitoring?.alarmEmail).toBeUndefined();
    }
    expect(applyContextOverrides(appWith({ alarmEmail: ' ops@example.org ' }), mockDemoConfig).monitoring?.alarmEmail).toBe('ops@example.org');
  });
  it('applies the provisioner, monitoring and TAK Server overrides', () => {
    const result = applyContextOverrides(
      appWith({
        provisionerEnabled: 'true',
        provisionerRevision: 123456,
        provisionerAuthentikTokenSecretArn: 'arn:aws:secretsmanager:ap-southeast-2:123456789012:secret:t-AbCdEf',
        alarmTopicArn: 'arn:aws:sns:ap-southeast-2:123456789012:ops',
        alarmEmail: 'ops@example.org',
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
    expect(result.monitoring?.alarmEmail).toBe('ops@example.org');
    expect(result.takServer).toEqual({ hostOverride: 'tak.internal.example', tlsServerName: 'ops.demo.tak.nz' });
  });
});

describe('applyContextOverrides for the bedrockStack block', () => {
  it('keeps the base values when no override is set', () => {
    const result = applyContextOverrides(appWith({}), mockDemoConfig);
    expect(result.bedrockStack).toMatchObject(mockDemoConfig.bedrockStack!);
    expect(result.bedrockStack?.arcgis?.secretName).toBeUndefined();
  });

  it('leaves every value undefined when neither the base nor the context sets it', () => {
    const { bedrockStack: _unused, ...withoutBlock } = mockDemoConfig;
    const result = applyContextOverrides(appWith({}), withoutBlock);
    expect(result.bedrockStack?.enabled).toBeUndefined();
    expect(result.bedrockStack?.knowledgeBases).toBeUndefined();
    expect(result.bedrockStack?.removalPolicy).toBeUndefined();
    expect(result.bedrockStack?.documentsBucket?.versioned).toBeUndefined();
    expect(result.bedrockStack?.documentsBucket?.autoDeleteObjects).toBeUndefined();
    expect(result.bedrockStack?.arcgis?.secretName).toBeUndefined();
  });

  it('lets bedrockStackEnabled=false override a true profile value', () => {
    expect(applyContextOverrides(appWith({ bedrockStackEnabled: 'false' }), mockDemoConfig).bedrockStack?.enabled).toBe(false);
    expect(applyContextOverrides(appWith({ bedrockStackEnabled: false }), mockProdConfig).bedrockStack?.enabled).toBe(false);
  });

  it('turns the stack on from the context', () => {
    const { bedrockStack: _unused, ...withoutBlock } = mockDemoConfig;
    expect(applyContextOverrides(appWith({ bedrockStackEnabled: 'true' }), withoutBlock).bedrockStack?.enabled).toBe(true);
  });

  it('applies allowSameRegion and the knowledge base name suffix, and treats an empty suffix as unset', () => {
    const result = applyContextOverrides(
      appWith({ bedrockStackAllowSameRegion: 'true', bedrockKnowledgeBaseNameSuffix: 'demo' }),
      mockDemoConfig
    );
    expect(result.bedrockStack?.allowSameRegion).toBe(true);
    expect(result.bedrockStack?.knowledgeBaseNameSuffix).toBe('demo');
    expect(applyContextOverrides(appWith({ bedrockKnowledgeBaseNameSuffix: '' }), mockDemoConfig).bedrockStack?.knowledgeBaseNameSuffix).toBeUndefined();
    expect(applyContextOverrides(appWith({}), mockDemoConfig).bedrockStack?.allowSameRegion).toBeUndefined();
  });
  it('applies the knowledge base list and lets an empty string clear it', () => {
    expect(
      applyContextOverrides(appWith({ bedrockKnowledgeBases: 'a-kb, b-kb' }), mockDemoConfig).bedrockStack?.knowledgeBases
    ).toEqual(['a-kb', 'b-kb']);
    expect(applyContextOverrides(appWith({ bedrockKnowledgeBases: '' }), mockDemoConfig).bedrockStack?.knowledgeBases).toEqual([]);
    expect(
      applyContextOverrides(appWith({ bedrockKnowledgeBases: ['x-kb'] }), mockDemoConfig).bedrockStack?.knowledgeBases
    ).toEqual(['x-kb']);
  });

  it('applies the removal policy, bucket and secret name overrides, false overriding true', () => {
    const result = applyContextOverrides(
      appWith({
        bedrockStackRemovalPolicy: 'retain',
        bedrockDocumentsVersioned: 'true',
        bedrockDocumentsAutoDelete: 'false',
        bedrockArcgisSecretName: 'my-arcgis',
        bedrockCloudtakSecretName: 'my-cloudtak',
      }),
      mockDemoConfig
    );
    expect(result.bedrockStack?.removalPolicy).toBe('retain');
    expect(result.bedrockStack?.documentsBucket).toEqual({ versioned: true, autoDeleteObjects: false });
    expect(result.bedrockStack?.arcgis?.secretName).toBe('my-arcgis');
    expect(result.bedrockStack?.cloudtak?.secretName).toBe('my-cloudtak');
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
