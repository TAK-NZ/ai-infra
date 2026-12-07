import { validateBedrockStackConfig, validateBotConfig, validateEnvType, validateStackName } from '../../lib/utils/validation';
import { ContextEnvironmentConfig } from '../../lib/stack-config';
import { mockDemoConfig, mockProdConfig } from '../__fixtures__/mock-configs';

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

  it('accepts a valid region and runtime id', () => {
    expect(() => validateBotConfig(withBedrock({ region: 'us-west-2', agentRuntimeIds: ['relay_Demo-MqF77XD05K'] }))).not.toThrow();
  });

  it('rejects a bad bedrock region', () => {
    expect(() => validateBotConfig(withBedrock({ region: 'Sydney' }))).toThrow(/bedrock.region/);
  });
});

describe('validateBedrockStackConfig', () => {
  function withStack(
    bedrockStack: NonNullable<ContextEnvironmentConfig['bedrockStack']>,
    overrides: Partial<ContextEnvironmentConfig> = {}
  ): ContextEnvironmentConfig {
    return { ...mockDemoConfig, ...overrides, bedrockStack };
  }

  it('accepts a config without the block and the Demo and Prod mocks', () => {
    const { bedrockStack: _unused, ...withoutBlock } = mockDemoConfig;
    expect(() => validateBedrockStackConfig(withoutBlock)).not.toThrow();
    expect(() => validateBedrockStackConfig(mockDemoConfig)).not.toThrow();
    expect(() => validateBedrockStackConfig(mockProdConfig)).not.toThrow();
  });

  it.each(['ab', 'Upper-case', '-leading', 'trailing-', 'under_score', 'a'.repeat(64)])('rejects knowledge base name %s', (name) => {
    expect(() => validateBedrockStackConfig(withStack({ knowledgeBases: [name] }))).toThrow(/knowledgeBases entry/);
  });

  it('rejects duplicate names and names with the same output suffix', () => {
    expect(() => validateBedrockStackConfig(withStack({ knowledgeBases: ['nzdf', 'nzdf'] }))).toThrow(/Duplicate/);
    expect(() => validateBedrockStackConfig(withStack({ knowledgeBases: ['nema-cdem', 'nema--cdem'] }))).toThrow(/same output name suffix/);
  });

  it('checks the block even when it is not enabled', () => {
    expect(() => validateBedrockStackConfig(withStack({ enabled: false, knowledgeBases: ['BAD'] }))).toThrow(/knowledgeBases entry/);
  });

  it('accepts removal policies case-insensitively and rejects others', () => {
    expect(() => validateBedrockStackConfig(withStack({ removalPolicy: 'RETAIN' }))).not.toThrow();
    expect(() => validateBedrockStackConfig(withStack({ removalPolicy: 'snapshot' }))).toThrow(/removalPolicy/);
  });

  it('needs an effective destroy policy for autoDeleteObjects', () => {
    expect(() =>
      validateBedrockStackConfig(withStack({ removalPolicy: 'retain', documentsBucket: { autoDeleteObjects: true } }))
    ).toThrow(/autoDeleteObjects needs a destroy/);
    // Unset removalPolicy falls back to general.removalPolicy
    expect(() =>
      validateBedrockStackConfig(withStack({ documentsBucket: { autoDeleteObjects: true } }, { general: { ...mockDemoConfig.general, removalPolicy: 'retain' } }))
    ).toThrow(/autoDeleteObjects needs a destroy/);
    expect(() =>
      validateBedrockStackConfig(withStack({ documentsBucket: { autoDeleteObjects: true } }, { general: { ...mockDemoConfig.general, removalPolicy: 'DESTROY' } }))
    ).not.toThrow();
  });

  it('rejects a bad ArcGIS secret name', () => {
    expect(() => validateBedrockStackConfig(withStack({ arcgis: { secretName: 'has space' } }))).toThrow(/secretName/);
    expect(() => validateBedrockStackConfig(withStack({ arcgis: { secretName: '' } }))).toThrow(/secretName/);
    expect(() => validateBedrockStackConfig(withStack({ arcgis: { secretName: 'tak/arcgis-credentials' } }))).not.toThrow();
  });
  it('rejects a bad CloudTAK secret name', () => {
    expect(() => validateBedrockStackConfig(withStack({ cloudtak: { secretName: 'has space' } }))).toThrow(/bedrockStack.cloudtak.secretName/);
    expect(() => validateBedrockStackConfig(withStack({ cloudtak: { secretName: '' } }))).toThrow(/bedrockStack.cloudtak.secretName/);
    expect(() => validateBedrockStackConfig(withStack({ cloudtak: { secretName: 'tak/cloudtak-feeds' } }))).not.toThrow();
  });

  it('rejects an enabled stack in Auckland or without a valid region', () => {
    expect(() =>
      validateBedrockStackConfig(withStack({ enabled: true }, { bedrock: { region: 'ap-southeast-6' } }))
    ).toThrow(/Auckland.*no Bedrock Agents or Knowledge Bases/);
    expect(() => validateBedrockStackConfig(withStack({ enabled: true }, { bedrock: {} }))).toThrow(/needs bedrock.region/);
    expect(() => validateBedrockStackConfig(withStack({ enabled: true }, { bedrock: { region: 'nowhere' } }))).toThrow(/Invalid bedrock.region/);
  });

  it('does not check the region when the stack is not enabled', () => {
    expect(() =>
      validateBedrockStackConfig(withStack({ enabled: false }, { bedrock: { region: 'ap-southeast-6' } }))
    ).not.toThrow();
  });
});
