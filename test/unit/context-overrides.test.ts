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
