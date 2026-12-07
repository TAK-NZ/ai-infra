import { Match } from 'aws-cdk-lib/assertions';
import { CloudFormationResource, CloudFormationTemplate } from '../__helpers__/cdk-test-utils';
import { bedrockConfig, PolicyStatement, synthBedrock } from '../__helpers__/stack-fixtures';
import { ContextEnvironmentConfig } from '../../lib/stack-config';
import { validateBedrockStackConfig } from '../../lib/utils/validation';
import { applyContextOverrides } from '../../lib/utils/context-overrides';
import { mockDemoConfig } from '../__fixtures__/mock-configs';

const REGION = 'ap-southeast-2';

type AgentRuntime = NonNullable<ContextEnvironmentConfig['bedrockStack']>['agentRuntime'];
const withRuntime = (agentRuntime: AgentRuntime): ContextEnvironmentConfig => {
  const base = bedrockConfig();
  return { ...base, bedrockStack: { ...base.bedrockStack, agentRuntime } };
};
const ENABLED: AgentRuntime = { enabled: true };

const resourcesOf = (template: CloudFormationTemplate, type: string): CloudFormationResource[] =>
  Object.values(template.Resources ?? {}).filter((r) => r.Type === type);

describe('AgentCore Runtime in the Bedrock stack', () => {
  describe('off by default', () => {
    it.each<AgentRuntime>([undefined, {}, { enabled: false }])('creates no runtime for agentRuntime %p', (agentRuntime) => {
      const { template } = synthBedrock(withRuntime(agentRuntime), REGION);
      template.resourceCountIs('AWS::BedrockAgentCore::Runtime', 0);
      expect(Object.keys((template.toJSON() as CloudFormationTemplate).Outputs ?? {}).filter((name) => name.includes('AgentRuntime'))).toEqual([]);
    });
  });

  describe('enabled', () => {
    const { template } = synthBedrock(withRuntime(ENABLED), REGION);
    const json = template.toJSON() as CloudFormationTemplate;

    it('creates one runtime from an arm64 container, named after the environment', () => {
      template.resourceCountIs('AWS::BedrockAgentCore::Runtime', 1);
      template.hasResourceProperties('AWS::BedrockAgentCore::Runtime', {
        AgentRuntimeName: 'relay_Demo',
        ProtocolConfiguration: 'HTTP',
        NetworkConfiguration: { NetworkMode: 'PUBLIC' },
        LifecycleConfiguration: { IdleRuntimeSessionTimeout: 1800 },
        AgentRuntimeArtifact: { ContainerConfiguration: { ContainerUri: Match.anyValue() } },
      });
    });

    it('gives the agent the model, the knowledge bases and the two Lambdas through its environment', () => {
      const runtime = resourcesOf(json, 'AWS::BedrockAgentCore::Runtime')[0]!;
      const env = runtime.Properties!.EnvironmentVariables as Record<string, unknown>;
      expect(env.MODEL_ID).toBe('au.anthropic.claude-sonnet-5-5');
      expect(env.KNOWLEDGE_BASE_RESULTS).toBe('8');
      expect(env.SESSION_IDLE_SECONDS).toBe('1800');
      expect(JSON.stringify(env.KNOWLEDGE_BASE_IDS)).toMatch(/Fn::GetAtt.*KnowledgeBase/);
      expect(JSON.stringify(env.GEOJSON_LAMBDA_ARN)).toContain('Fn::GetAtt');
      expect(JSON.stringify(env.ARCGIS_LAMBDA_ARN)).toContain('Fn::GetAtt');
      expect(JSON.stringify(env.CLOUDTAK_LAMBDA_ARN)).toContain('Fn::GetAtt');
    });

    it('lets only AgentCore of this account assume the execution role', () => {
      const roles = resourcesOf(json, 'AWS::IAM::Role').filter((role) =>
        JSON.stringify(role.Properties?.AssumeRolePolicyDocument).includes('bedrock-agentcore.amazonaws.com'));
      expect(roles).toHaveLength(1);
      const statement = (roles[0]!.Properties!.AssumeRolePolicyDocument as { Statement: Array<Record<string, unknown>> }).Statement[0]!;
      expect(statement.Principal).toEqual({ Service: 'bedrock-agentcore.amazonaws.com' });
      expect(JSON.stringify(statement.Condition)).toContain('aws:SourceAccount');
      expect(JSON.stringify(statement.Condition)).toContain(':bedrock-agentcore:');
    });

    it('scopes the model, knowledge base and Lambda permissions of the role', () => {
      const policy = resourcesOf(json, 'AWS::IAM::Policy').find((p) => JSON.stringify(p.Properties).includes('KnowledgeBaseSearch'))!;
      const statements = (policy.Properties!.PolicyDocument as { Statement: PolicyStatement[] }).Statement as Array<PolicyStatement & { Sid?: string }>;
      const bySid = (sid: string) => statements.find((s) => s.Sid === sid)!;
      expect(bySid('KnowledgeBaseSearch').Action).toBe('bedrock:Retrieve');
      expect(JSON.stringify(bySid('KnowledgeBaseSearch').Resource)).toContain(':knowledge-base/');
      expect(JSON.stringify(bySid('KnowledgeBaseSearch').Resource)).not.toContain('knowledge-base/*');
      expect(bySid('Tools').Action).toBe('lambda:InvokeFunction');
      expect((bySid('Tools').Resource as unknown[]).length).toBe(3);
      const model = JSON.stringify(bySid('Model').Resource);
      expect(model).toContain('inference-profile/au.anthropic.claude-sonnet-5-5');
      expect(model).toContain('foundation-model/anthropic.*');
      expect(statements.some((s) => s.Resource === '*' && String(s.Action).includes('bedrock:'))).toBe(false);
    });

    it('outputs the runtime ARN and id next to the other Bedrock outputs', () => {
      expect(Object.keys(json.Outputs ?? {})).toEqual(expect.arrayContaining(['BedrockAgentRuntimeArn', 'BedrockAgentRuntimeId']));
      expect((json.Outputs as Record<string, { Export?: { Name: string } }>).BedrockAgentRuntimeArn!.Export!.Name).toBe('TAK-Demo-AiInfraBedrock-BedrockAgentRuntimeArn');
    });
  });

  it('takes the model and the result count from the config', () => {
    const { template } = synthBedrock(withRuntime({ enabled: true, modelId: 'global.anthropic.claude-sonnet-4-5', knowledgeBaseResults: 5 }), REGION);
    const runtime = resourcesOf(template.toJSON() as CloudFormationTemplate, 'AWS::BedrockAgentCore::Runtime')[0]!;
    const env = runtime.Properties!.EnvironmentVariables as Record<string, unknown>;
    expect(env.MODEL_ID).toBe('global.anthropic.claude-sonnet-4-5');
    expect(env.KNOWLEDGE_BASE_RESULTS).toBe('5');
  });

  it('makes a runtime name from a stack name with other characters', () => {
    const config = { ...withRuntime(ENABLED), stackName: 'Try-2' };
    const { template } = synthBedrock(config, REGION);
    template.hasResourceProperties('AWS::BedrockAgentCore::Runtime', { AgentRuntimeName: 'relay_Try_2' });
  });
});

describe('agentRuntime validation', () => {
  const validate = (agentRuntime: NonNullable<ContextEnvironmentConfig['bedrockStack']>['agentRuntime'], knowledgeBases: string[] = ['nema-cdem']) =>
    validateBedrockStackConfig({ ...mockDemoConfig, bedrockStack: { enabled: true, knowledgeBases, agentRuntime } } as ContextEnvironmentConfig);

  it('accepts the defaults and a profile id', () => {
    expect(() => validate({ enabled: true })).not.toThrow();
    expect(() => validate({ enabled: true, modelId: 'au.anthropic.claude-sonnet-5-5', knowledgeBaseResults: 100 })).not.toThrow();
  });

  it('rejects a bad model id and a bad result count', () => {
    expect(() => validate({ modelId: 'bad id' })).toThrow(/agentRuntime.modelId/);
    expect(() => validate({ knowledgeBaseResults: 0 })).toThrow(/knowledgeBaseResults/);
    expect(() => validate({ knowledgeBaseResults: 101 })).toThrow(/knowledgeBaseResults/);
    expect(() => validate({ knowledgeBaseResults: 2.5 })).toThrow(/knowledgeBaseResults/);
  });

  it('needs a knowledge base when it is enabled', () => {
    expect(() => validate({ enabled: true }, [])).toThrow(/at least one/);
    expect(() => validate({ enabled: false }, [])).not.toThrow();
  });
});

describe('agentRuntime context overrides', () => {
  const appWith = (values: Record<string, unknown>) => ({ node: { tryGetContext: (key: string) => values[key] } }) as never;

  it('leaves everything unset without an override', () => {
    const result = applyContextOverrides(appWith({}), mockDemoConfig).bedrockStack?.agentRuntime;
    expect(result?.enabled).toBeUndefined();
    expect(result?.modelId).toBeUndefined();
    expect(result?.knowledgeBaseResults).toBeUndefined();
  });

  it('applies the three overrides and treats an empty model id as unset', () => {
    const result = applyContextOverrides(
      appWith({ agentRuntimeEnabled: 'true', agentRuntimeModelId: 'my.model', agentRuntimeKnowledgeBaseResults: '6' }),
      mockDemoConfig,
    ).bedrockStack?.agentRuntime;
    expect(result).toMatchObject({ enabled: true, modelId: 'my.model', knowledgeBaseResults: 6 });
    expect(applyContextOverrides(appWith({ agentRuntimeModelId: '' }), mockDemoConfig).bedrockStack?.agentRuntime?.modelId).toBeUndefined();
  });
});
