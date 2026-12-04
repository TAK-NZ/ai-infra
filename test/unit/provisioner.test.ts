import { Match } from 'aws-cdk-lib/assertions';
import { CloudFormationTemplate } from '../__helpers__/cdk-test-utils';
import { ACCOUNT, asList, demoTemplate, resourceStrings, roleStatements, testStyleTemplate } from '../__helpers__/stack-fixtures';

const TOKEN_ARN = 'arn:aws:secretsmanager:ap-southeast-2:123456789012:secret:authentik-ai-infra-token-AbCdEf';

describe.each([
  { name: 'Demo-style', build: demoTemplate, region: 'ap-southeast-2' },
  { name: 'Test-style', build: testStyleTemplate, region: 'us-west-2' },
])('provisioner, $name', ({ build, region }) => {
  const template = build({ provisioner: { enabled: true, revision: '4242' } });
  const statements = roleStatements(template, 'ProvisionerProvisionerFunctionServiceRole');

  it('creates the custom resource with revision, bucket and key', () => {
    template.resourceCountIs('AWS::CloudFormation::CustomResource', 1);
    template.hasResourceProperties('AWS::CloudFormation::CustomResource', {
      Revision: '4242',
      ConfigBucket: Match.anyValue(),
      ConfigKey: 'ai-infra/bots.yaml',
    });
  });

  it('starts the bot service only after the provisioner has run', () => {
    const resources = template.toJSON().Resources as Record<string, { Type: string; DependsOn?: string[] }>;
    const customResource = Object.keys(resources).find((id) => resources[id]?.Type === 'AWS::CloudFormation::CustomResource');
    const service = Object.values(resources).find((r) => r.Type === 'AWS::ECS::Service');
    expect(customResource).toBeDefined();
    expect(service?.DependsOn).toContain(customResource);
  });
  it('runs the handler on Node 22 with the environment it reads and no Authentik token value', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      Runtime: 'nodejs22.x',
      Handler: 'index.onEvent',
      Timeout: 300,
      MemorySize: 256,
      Environment: {
        Variables: Match.objectLike({
          CONFIG_KEY: 'ai-infra/bots.yaml',
          AUTHENTIK_GROUP_PREFIX: 'tak_',
          SECRET_PREFIX: 'TAK-Demo-AiInfra/bots',
          AUTHENTIK_URL: { 'Fn::ImportValue': 'TAK-Demo-AuthInfra-AuthentikUrl' },
          AUTHENTIK_TOKEN_SECRET_ARN: { 'Fn::ImportValue': 'TAK-Demo-AuthInfra-AuthentikAiInfraTokenArn' },
        }),
      },
    });
  });

  it('cannot touch the certificate secrets and has no S3 permission beyond the config key', () => {
    const text = JSON.stringify(statements);
    expect(text).not.toContain('/cert/');
    const s3 = statements.filter((s) => asList(s.Action).some((a) => a.startsWith('s3:')));
    expect(s3).toHaveLength(1);
    expect(s3[0]?.Action).toBe('s3:GetObject');
    expect(resourceStrings(s3[0]!)[0]).toContain('/ai-infra/bots.yaml');
    const secrets = statements.filter((s) => asList(s.Action).some((a) => a.startsWith('secretsmanager:')));
    expect(secrets.flatMap((s) => resourceStrings(s))).toEqual([
      JSON.stringify({ 'Fn::ImportValue': 'TAK-Demo-AuthInfra-AuthentikAiInfraTokenArn' }),
      JSON.stringify(`arn:aws:secretsmanager:${region}:${ACCOUNT}:secret:TAK-Demo-AiInfra/bots/password/*`),
    ]);
    expect(statements.flatMap((s) => asList(s.Action)).filter((a) => a.startsWith('iam:'))).toEqual([]);
  });

  it('adds the function ARN output and keeps the token away from the bot role', () => {
    const outputs = (template.toJSON() as CloudFormationTemplate).Outputs ?? {};
    expect(outputs.ProvisionerFunctionArn?.Export?.Name).toBe('TAK-Demo-AiInfra-ProvisionerFunctionArn');
    expect(JSON.stringify(roleStatements(template, 'BotServiceBotTaskRole'))).not.toMatch(/Authentik/i);
  });
});

describe('provisioner settings', () => {
  it('defaults the revision to unset', () => {
    demoTemplate({ provisioner: { enabled: true } }).hasResourceProperties('AWS::CloudFormation::CustomResource', { Revision: 'unset' });
  });

  it('uses the configured token secret instead of the proposed AuthInfra export', () => {
    const template = demoTemplate({ provisioner: { enabled: true, authentikTokenSecretArn: TOKEN_ARN } });
    const json = JSON.stringify(template.toJSON());
    expect(json).toContain(TOKEN_ARN);
    expect(json).not.toContain('AuthentikAiInfraTokenArn');
  });

  it('creates nothing when enabled is false or the block is empty', () => {
    for (const provisioner of [{ enabled: false }, {}]) {
      const template = demoTemplate({ provisioner });
      template.resourceCountIs('AWS::Lambda::Function', 0);
      template.resourceCountIs('AWS::CloudFormation::CustomResource', 0);
    }
  });
});
