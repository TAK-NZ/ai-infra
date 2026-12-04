/**
 * Stack builders for the synth tests: a Demo-style stack (cdk.json dev-test, ap-southeast-2) and a
 * Test-style stack (config/examples/test.cdk-context.json: stack in us-west-2, stackName Demo, Bedrock in ap-southeast-2).
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { AiInfraStack } from '../../lib/ai-infra-stack';
import { AiInfraBedrockStack } from '../../lib/ai-infra-bedrock-stack';
import { ContextEnvironmentConfig } from '../../lib/stack-config';
import { CDKTestHelper, CloudFormationResource, CloudFormationTemplate } from './cdk-test-utils';

const root = join(__dirname, '..', '..');
const cdkJson = JSON.parse(readFileSync(join(root, 'cdk.json'), 'utf8'));
const testContext = JSON.parse(readFileSync(join(root, 'config', 'examples', 'test.cdk-context.json'), 'utf8')).context.test;

/** The feature flags from cdk.json, so the tests synthesize like `cdk synth` does */
const featureFlags = Object.fromEntries(
  Object.entries(cdkJson.context as Record<string, unknown>).filter(([key]) => key.startsWith('@aws-cdk/')),
);

export const ACCOUNT = '123456789012';

export function demoConfig(overrides: Partial<ContextEnvironmentConfig> = {}): ContextEnvironmentConfig {
  return { ...cdkJson.context['dev-test'], usePreBuiltImages: true, ...overrides };
}

export function testStyleConfig(overrides: Partial<ContextEnvironmentConfig> = {}): ContextEnvironmentConfig {
  return {
    ...cdkJson.context['dev-test'],
    usePreBuiltImages: true,
    stackName: testContext.stackName,
    bedrock: testContext.bedrock,
    ...overrides,
  };
}

export function synth(envConfig: ContextEnvironmentConfig, region: string): { app: App; stack: AiInfraStack; template: Template } {
  const app = CDKTestHelper.createTestApp(featureFlags);
  const stack = new AiInfraStack(app, `TAK-${envConfig.stackName}-AiInfra`, {
    environment: 'dev-test',
    envConfig,
    env: { account: ACCOUNT, region },
  });
  return { app, stack, template: Template.fromStack(stack) };
}

/** cdk.json dev-test with the bedrockStack block of the profile (prod passes its own overrides) */
export function bedrockConfig(overrides: Partial<ContextEnvironmentConfig> = {}): ContextEnvironmentConfig {
  return { ...cdkJson.context['dev-test'], usePreBuiltImages: true, ...overrides };
}

export function synthBedrock(
  envConfig: ContextEnvironmentConfig,
  region: string,
  environment: 'prod' | 'dev-test' = 'dev-test',
): { app: App; stack: AiInfraBedrockStack; template: Template } {
  const app = CDKTestHelper.createTestApp(featureFlags);
  const stack = new AiInfraBedrockStack(app, `TAK-${envConfig.stackName}-AiInfraBedrock`, {
    environment,
    envConfig,
    env: { account: ACCOUNT, region },
  });
  return { app, stack, template: Template.fromStack(stack) };
}

export const demoTemplate = (overrides: Partial<ContextEnvironmentConfig> = {}): Template =>
  synth(demoConfig(overrides), 'ap-southeast-2').template;

export const testStyleTemplate = (overrides: Partial<ContextEnvironmentConfig> = {}): Template =>
  synth(testStyleConfig(overrides), 'us-west-2').template;

export interface PolicyStatement {
  Sid?: string;
  Effect: string;
  Action: string | string[];
  Resource: unknown;
}

export const asList = <T>(value: T | T[]): T[] => (Array.isArray(value) ? value : [value]);

/** Statements of the inline policies attached to the role with the given logical id prefix */
export function roleStatements(template: Template, roleIdPrefix: string): PolicyStatement[] {
  const json = template.toJSON() as CloudFormationTemplate;
  const statements: PolicyStatement[] = [];
  for (const resource of Object.values(json.Resources ?? {}) as CloudFormationResource[]) {
    if (resource.Type !== 'AWS::IAM::Policy') continue;
    const properties = resource.Properties as { Roles: Array<{ Ref: string }>; PolicyDocument: { Statement: PolicyStatement[] } };
    if (properties.Roles.some((role) => role.Ref.startsWith(roleIdPrefix))) {
      statements.push(...properties.PolicyDocument.Statement);
    }
  }
  return statements;
}

/** Resources of a statement as flat JSON strings, so tests can match on ARN text */
export const resourceStrings = (statement: PolicyStatement): string[] => asList(statement.Resource).map((r) => JSON.stringify(r));
