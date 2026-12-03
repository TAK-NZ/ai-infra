import { validateBotConfig, validateEnvType, validateStackName } from '../../lib/utils/validation';
import { ContextEnvironmentConfig } from '../../lib/stack-config';
import { mockDemoConfig } from '../__fixtures__/mock-configs';

function withEcs(ecs: Partial<ContextEnvironmentConfig['ecs']>): ContextEnvironmentConfig {
  return { ...mockDemoConfig, ecs: { ...mockDemoConfig.ecs, ...ecs } };
}

function withBedrock(bedrock: NonNullable<ContextEnvironmentConfig['bedrock']>): ContextEnvironmentConfig {
  return { ...mockDemoConfig, bedrock };
}

describe('validateEnvType and validateStackName', () => {
  it('accepts known environment types and rejects others', () => {
    expect(() => validateEnvType('prod')).not.toThrow();
    expect(() => validateEnvType('dev-test')).not.toThrow();
    expect(() => validateEnvType('staging')).toThrow(/Invalid environment type/);
  });

  it('accepts valid stack names and rejects invalid ones', () => {
    expect(() => validateStackName('Demo')).not.toThrow();
    expect(() => validateStackName('')).toThrow(/cannot be empty/);
    expect(() => validateStackName('1Demo')).toThrow(/Invalid stack name/);
  });
});

describe('validateBotConfig', () => {
  it('accepts the Demo config', () => {
    expect(() => validateBotConfig(mockDemoConfig)).not.toThrow();
  });

  it.each([0, 1])('accepts desiredCount %i', (desiredCount) => {
    expect(() => validateBotConfig(withEcs({ desiredCount }))).not.toThrow();
  });

  it.each([2, -1])('rejects desiredCount %i', (desiredCount) => {
    expect(() => validateBotConfig(withEcs({ desiredCount }))).toThrow(/desired count must be 0 or 1/);
  });

  it('accepts valid Fargate cpu and memory pairs', () => {
    expect(() => validateBotConfig(withEcs({ taskCpu: 512, taskMemory: 2048 }))).not.toThrow();
    expect(() => validateBotConfig(withEcs({ taskCpu: 1024, taskMemory: 8192 }))).not.toThrow();
  });

  it('rejects an unknown cpu value', () => {
    expect(() => validateBotConfig(withEcs({ taskCpu: 300 }))).toThrow(/Invalid Fargate task CPU/);
  });

  it('rejects an invalid cpu and memory pair', () => {
    expect(() => validateBotConfig(withEcs({ taskCpu: 256, taskMemory: 4096 }))).toThrow(/task memory/);
    expect(() => validateBotConfig(withEcs({ taskCpu: 512, taskMemory: 1500 }))).toThrow(/task memory/);
  });

  it('accepts valid agent and knowledge base ids', () => {
    expect(() => validateBotConfig(withBedrock({ region: 'us-west-2', agentIds: ['VD0WWTPDKM'], knowledgeBaseIds: ['LIW8M4VS28'] }))).not.toThrow();
  });

  it.each(['dvzvxnlgeu', 'SHORT', 'TOOLONGID123', 'BAD-ID-123!'])('rejects agent id %s', (id) => {
    expect(() => validateBotConfig(withBedrock({ agentIds: [id] }))).toThrow(/agent id/);
  });

  it('rejects a bad knowledge base id', () => {
    expect(() => validateBotConfig(withBedrock({ knowledgeBaseIds: ['nope'] }))).toThrow(/knowledge base id/);
  });

  it('rejects a bad bedrock region', () => {
    expect(() => validateBotConfig(withBedrock({ region: 'Sydney' }))).toThrow(/bedrock.region/);
  });
});
