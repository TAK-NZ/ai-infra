import { readFileSync } from 'fs';
import { join } from 'path';
import { ContextEnvironmentConfig } from '../../lib/stack-config';
import { validateBotConfig } from '../../lib/utils/validation';
import { mockDemoConfig, mockProdConfig } from '../__fixtures__/mock-configs';

const cdkJson = JSON.parse(readFileSync(join(__dirname, '../../cdk.json'), 'utf8'));

describe('cdk.json context profiles', () => {
  it('has dev-test matching the Demo mock', () => {
    expect(cdkJson.context['dev-test']).toMatchObject({
      stackName: 'Demo',
      ecs: mockDemoConfig.ecs,
      bot: mockDemoConfig.bot,
      bedrock: mockDemoConfig.bedrock,
      general: mockDemoConfig.general,
      ecr: mockDemoConfig.ecr,
    });
  });

  it('has prod with empty bedrock lists and retained resources', () => {
    const prod = cdkJson.context.prod as ContextEnvironmentConfig;
    expect(prod.stackName).toBe('Prod');
    expect(prod.general.removalPolicy).toBe('retain');
    expect(prod.ecs.enableEcsExec).toBe(false);
    expect(prod.bedrock?.agentIds).toEqual([]);
    expect(prod.bedrock?.knowledgeBaseIds).toEqual([]);
  });

  it('passes validation for both profiles', () => {
    expect(() => validateBotConfig(cdkJson.context['dev-test'])).not.toThrow();
    expect(() => validateBotConfig(cdkJson.context.prod)).not.toThrow();
    expect(() => validateBotConfig(mockProdConfig)).not.toThrow();
  });

  it('has no provisioner, monitoring or takServer keys yet', () => {
    for (const profile of ['dev-test', 'prod']) {
      expect(cdkJson.context[profile].provisioner).toBeUndefined();
      expect(cdkJson.context[profile].monitoring).toBeUndefined();
      expect(cdkJson.context[profile].takServer).toBeUndefined();
    }
  });
});
