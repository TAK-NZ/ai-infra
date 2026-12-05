import { readFileSync } from 'fs';
import { join } from 'path';
import { ContextEnvironmentConfig } from '../../lib/stack-config';
import { bedrockStackId, knowledgeBaseOutputSuffix, resolveBedrockStackPlan } from '../../lib/utils/bedrock-stack';
import { mockDemoConfig } from '../__fixtures__/mock-configs';

function config(
  bedrockStack: ContextEnvironmentConfig['bedrockStack'],
  region: string | null = 'ap-southeast-2'
): ContextEnvironmentConfig {
  return { ...mockDemoConfig, bedrock: region === null ? {} : { region }, bedrockStack };
}

describe('resolveBedrockStackPlan', () => {
  it('does not create the stack when enabled is unset or false', () => {
    expect(resolveBedrockStackPlan(config(undefined), 'us-west-2').create).toBe(false);
    expect(resolveBedrockStackPlan(config({}), 'us-west-2').create).toBe(false);
    const plan = resolveBedrockStackPlan(config({ enabled: false }), 'us-west-2');
    expect(plan.create).toBe(false);
    expect(plan.reason).toMatch(/enabled/);
  });

  it('does not create the stack when the regions are equal', () => {
    const plan = resolveBedrockStackPlan(config({ enabled: true }), 'ap-southeast-2');
    expect(plan.create).toBe(false);
    expect(plan.region).toBeUndefined();
    expect(plan.reason).toMatch(/TAK region/);
  });

  it('creates the stack in the TAK region only when allowSameRegion is true', () => {
    const plan = resolveBedrockStackPlan(config({ enabled: true, allowSameRegion: true }), 'ap-southeast-2');
    expect(plan.create).toBe(true);
    expect(plan.region).toBe('ap-southeast-2');
    expect(plan.reason).toMatch(/allowSameRegion/);
    expect(resolveBedrockStackPlan(config({ enabled: true, allowSameRegion: false }), 'ap-southeast-2').create).toBe(false);
  });
  it('names the switch when it refuses the same region', () => {
    expect(resolveBedrockStackPlan(config({ enabled: true }), 'ap-southeast-2').reason).toMatch(/allowSameRegion/);
  });
  it('allowSameRegion does not create the stack when it is not enabled', () => {
    expect(resolveBedrockStackPlan(config({ enabled: false, allowSameRegion: true }), 'ap-southeast-2').create).toBe(false);
  });
  it('does not create the stack without bedrock.region', () => {
    const plan = resolveBedrockStackPlan(config({ enabled: true }, null), 'us-west-2');
    expect(plan.create).toBe(false);
    expect(plan.reason).toMatch(/bedrock.region is not set/);
  });

  it.each(['us-west-2', 'ap-southeast-6'])('creates the stack in Sydney for the TAK region %s', (takRegion) => {
    const plan = resolveBedrockStackPlan(config({ enabled: true }), takRegion);
    expect(plan.create).toBe(true);
    expect(plan.region).toBe('ap-southeast-2');
  });
});

describe('bedrockStackId', () => {
  it('builds the stack name', () => {
    expect(bedrockStackId('Demo')).toBe('TAK-Demo-AiInfraBedrock');
    expect(bedrockStackId('Prod')).toBe('TAK-Prod-AiInfraBedrock');
  });
});

describe('knowledgeBaseOutputSuffix', () => {
  const cases: { name: string; suffix: string }[] = JSON.parse(
    readFileSync(join(__dirname, '../__fixtures__/kb-output-suffix.json'), 'utf8')
  );

  it.each(cases)('maps $name to $suffix', ({ name, suffix }) => {
    expect(knowledgeBaseOutputSuffix(name)).toBe(suffix);
  });
});
