import { Match } from 'aws-cdk-lib/assertions';
import { validateBotConfig } from '../../lib/utils/validation';
import { AiInfraStack } from '../../lib/ai-infra-stack';
import { CDKTestHelper, CloudFormationTemplate } from '../__helpers__/cdk-test-utils';
import {
  ACCOUNT,
  PolicyStatement,
  asList,
  demoConfig,
  demoTemplate,
  resourceStrings,
  roleStatements,
  synth,
  testStyleConfig,
  testStyleTemplate,
} from '../__helpers__/stack-fixtures';

const sydneyBedrock = { region: 'ap-southeast-2', agentIds: ['AAAAAAAAAA'], knowledgeBaseIds: ['BBBBBBBBBB'] };

// `region` is the stack region (ECR image, secret ARNs). `bedrockRegion` is bedrock.region (agent and knowledge base ARNs).
const styles = [
  { name: 'Demo-style (ap-southeast-2)', template: demoTemplate, region: 'ap-southeast-2', bedrockRegion: 'ap-southeast-2', agents: ['DVZVXNLGEU'], kbs: ['TCWQ8PTML3'] },
  { name: 'Test-style (stack us-west-2, Bedrock ap-southeast-2)', template: testStyleTemplate, region: 'us-west-2', bedrockRegion: 'ap-southeast-2', agents: ['LFJGHQCKJS'], kbs: ['YODVLOMG5K'] },
  {
    name: 'Test-Sydney (stack us-west-2, Bedrock ap-southeast-2)',
    template: () => synth(testStyleConfig({ bedrock: sydneyBedrock }), 'us-west-2').template,
    region: 'us-west-2',
    bedrockRegion: 'ap-southeast-2',
    agents: ['AAAAAAAAAA'],
    kbs: ['BBBBBBBBBB'],
  },
  {
    name: 'Prod-Auckland (stack ap-southeast-6, Bedrock ap-southeast-2)',
    template: () => synth(testStyleConfig({ bedrock: sydneyBedrock }), 'ap-southeast-6').template,
    region: 'ap-southeast-6',
    bedrockRegion: 'ap-southeast-2',
    agents: ['AAAAAAAAAA'],
    kbs: ['BBBBBBBBBB'],
  },
];

describe.each(styles)('bot service stack, $name', ({ template: build, region, bedrockRegion, agents, kbs }) => {
  const template = build();
  const taskStatements = roleStatements(template, 'BotServiceBotTaskRole');
  const find = (sid: string): PolicyStatement => {
    const statement = taskStatements.find((s) => s.Sid === sid);
    if (!statement) throw new Error(`No statement ${sid}`);
    return statement;
  };

  it('runs one Fargate task that is stopped before the new one starts, in private subnets', () => {
    template.resourceCountIs('AWS::ECS::Service', 1);
    template.hasResourceProperties('AWS::ECS::Service', {
      ServiceName: 'TAK-Demo-AiInfra-Bot',
      DesiredCount: 1,
      LaunchType: 'FARGATE',
      DeploymentConfiguration: {
        MaximumPercent: 100,
        MinimumHealthyPercent: 0,
        DeploymentCircuitBreaker: { Enable: true, Rollback: true },
      },
      NetworkConfiguration: {
        AwsvpcConfiguration: {
          AssignPublicIp: 'DISABLED',
          Subnets: [
            { 'Fn::ImportValue': 'TAK-Demo-BaseInfra-SubnetPrivateA' },
            { 'Fn::ImportValue': 'TAK-Demo-BaseInfra-SubnetPrivateB' },
          ],
        },
      },
    });
  });

  it('uses an ARM64 Linux task definition with the health check and the environment the bot reads', () => {
    template.hasResourceProperties('AWS::ECS::TaskDefinition', {
      RequiresCompatibilities: ['FARGATE'],
      RuntimePlatform: { CpuArchitecture: 'ARM64', OperatingSystemFamily: 'LINUX' },
      Cpu: '256',
      Memory: '512',
      ContainerDefinitions: [
        Match.objectLike({
          HealthCheck: Match.objectLike({ Command: ['CMD', 'node', 'dist/src/healthcheck.js'] }),
          Environment: Match.arrayWith([
            Match.objectLike({ Name: 'CONFIG_KEY', Value: 'ai-infra/bots.yaml' }),
            Match.objectLike({ Name: 'SECRET_PREFIX', Value: 'TAK-Demo-AiInfra/bots' }),
            Match.objectLike({ Name: 'TAK_HOST', Value: { 'Fn::ImportValue': 'TAK-Demo-TakInfra-TakServiceName' } }),
            Match.objectLike({ Name: 'TAK_COT_PORT', Value: '8089' }),
            Match.objectLike({ Name: 'TAK_ENROLL_PORT', Value: '8446' }),
            Match.objectLike({ Name: 'TAK_API_PORT', Value: '8443' }),
            Match.objectLike({ Name: 'ENVIRONMENT_NAME', Value: 'Demo' }),
          ]),
          LogConfiguration: Match.objectLike({ LogDriver: 'awslogs' }),
        }),
      ],
    });
    template.hasResourceProperties('AWS::Logs::LogGroup', { LogGroupName: '/aws/ecs/TAK-Demo-AiInfra-Bot', RetentionInDays: 7 });
  });

  it('takes the image from the BaseInfra ECR repository', () => {
    const json = JSON.stringify(template.toJSON());
    expect(json).toContain(`${ACCOUNT}.dkr.ecr.${region}.amazonaws.com/`);
    expect(json).toContain('TAK-Demo-BaseInfra-EcrArtifactsRepoArn');
  });

  it('grants the task role the exact config object and nothing broader in S3', () => {
    const s3 = taskStatements.filter((s) => asList(s.Action).some((a) => a.startsWith('s3:')));
    expect(s3).toHaveLength(1);
    expect(s3[0]?.Action).toBe('s3:GetObject');
    expect(JSON.stringify(s3[0]?.Resource)).toBe(
      JSON.stringify({ 'Fn::Join': ['', [{ 'Fn::ImportValue': 'TAK-Demo-BaseInfra-S3EnvConfigArn' }, '/ai-infra/bots.yaml']] }),
    );
  });

  it('splits secrets: passwords read only, certificates read and write', () => {
    const passwords = find('ReadBotPasswords');
    expect(asList(passwords.Action).sort()).toEqual(['secretsmanager:DescribeSecret', 'secretsmanager:GetSecretValue']);
    expect(passwords.Resource).toBe(`arn:aws:secretsmanager:${region}:${ACCOUNT}:secret:TAK-Demo-AiInfra/bots/password/*`);

    const certs = find('ManageBotCertificates');
    expect(asList(certs.Action).sort()).toEqual([
      'secretsmanager:CreateSecret',
      'secretsmanager:DescribeSecret',
      'secretsmanager:GetSecretValue',
      'secretsmanager:PutSecretValue',
      'secretsmanager:TagResource',
    ]);
    expect(certs.Resource).toBe(`arn:aws:secretsmanager:${region}:${ACCOUNT}:secret:TAK-Demo-AiInfra/bots/cert/*`);
  });

  it('allows InvokeAgent on the allow-listed agent aliases and Retrieve on the knowledge bases only', () => {
    const invoke = find('InvokeConfiguredAgents');
    expect(invoke.Action).toBe('bedrock:InvokeAgent');
    expect((asList(invoke.Resource) as string[]).sort()).toEqual(
      agents.map((id) => `arn:aws:bedrock:${bedrockRegion}:${ACCOUNT}:agent-alias/${id}/*`).sort(),
    );
    const retrieve = find('RetrieveConfiguredKnowledgeBases');
    expect(retrieve.Action).toBe('bedrock:Retrieve');
    expect((asList(retrieve.Resource) as string[]).sort()).toEqual(
      kbs.map((id) => `arn:aws:bedrock:${bedrockRegion}:${ACCOUNT}:knowledge-base/${id}`).sort(),
    );
  });

  it('keeps the task role scoped: no iam, no Authentik token, no PutMetricData, wildcard only for ECS Exec and logs', () => {
    const actions = taskStatements.flatMap((s) => asList(s.Action));
    expect(actions.filter((a) => a.startsWith('iam:'))).toEqual([]);
    expect(actions).not.toContain('cloudwatch:PutMetricData');
    expect(actions.filter((a) => a === '*' || a.endsWith(':*'))).toEqual([]);
    expect(JSON.stringify(taskStatements)).not.toMatch(/Authentik/i);
    for (const statement of taskStatements) {
      if (resourceStrings(statement).includes('"*"')) {
        expect(asList(statement.Action).every((a) => /^(ssmmessages|logs):/.test(a))).toBe(true);
      }
    }
  });

  it('gives the execution role only the managed task execution policy plus its log group', () => {
    template.hasResourceProperties('AWS::IAM::Role', {
      ManagedPolicyArns: [
        { 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, ':iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy']] },
      ],
    });
    const statements = roleStatements(template, 'BotServiceBotExecutionRole');
    expect(statements.flatMap((s) => asList(s.Action)).sort()).toEqual(['logs:CreateLogStream', 'logs:PutLogEvents']);
  });

  it('has a security group without ingress and with only the expected egress', () => {
    template.resourceCountIs('AWS::EC2::SecurityGroup', 1);
    template.hasResourceProperties('AWS::EC2::SecurityGroup', { SecurityGroupIngress: Match.absent() });
    const json = template.toJSON() as CloudFormationTemplate;
    const group = Object.values(json.Resources ?? {}).find((r) => r.Type === 'AWS::EC2::SecurityGroup');
    const egress = (group?.Properties as { SecurityGroupEgress: Array<{ IpProtocol: string; FromPort: number; ToPort: number; CidrIp?: string; CidrIpv6?: string }> }).SecurityGroupEgress;
    const ports = egress.map((e) => `${e.IpProtocol}/${e.FromPort}-${e.ToPort}`);
    expect([...new Set(ports)].sort()).toEqual(['tcp/443-443', 'tcp/53-53', 'tcp/8089-8089', 'tcp/8443-8443', 'tcp/8446-8446', 'udp/53-53']);
    expect(egress).toHaveLength(12);
    expect(egress.filter((e) => e.CidrIp === '0.0.0.0/0')).toHaveLength(6);
    expect(egress.filter((e) => e.CidrIpv6 === '::/0')).toHaveLength(6);
    template.resourceCountIs('AWS::EC2::SecurityGroupIngress', 0);
  });

  it('alarms on BotsNotReady and treats missing data as breaching for one task', () => {
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      Namespace: 'TAK/AiInfra',
      MetricName: 'BotsNotReady',
      Dimensions: [{ Name: 'Environment', Value: 'Demo' }],
      Statistic: 'Maximum',
      Period: 60,
      Threshold: 1,
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
      EvaluationPeriods: 3,
      DatapointsToAlarm: 3,
      TreatMissingData: 'breaching',
    });
  });
  it('notifies a topic it creates, on alarm and on recovery', () => {
    template.resourceCountIs('AWS::SNS::Topic', 1);
    template.hasResourceProperties('AWS::SNS::Topic', {
      TopicName: 'TAK-Demo-AiInfra-Alarms',
      DisplayName: 'TAK.NZ Demo AI bot alarms',
    });
    const topicId = Object.keys(template.findResources('AWS::SNS::Topic'))[0];
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmActions: [{ Ref: topicId }],
      OKActions: [{ Ref: topicId }],
    });
    template.resourceCountIs('AWS::SNS::Subscription', 0);
  });
  it('lets CloudWatch publish to the topic and requires TLS', () => {
    const policies = Object.values(template.findResources('AWS::SNS::TopicPolicy')) as Array<{ Properties: { PolicyDocument: { Statement: Array<Record<string, unknown>> } } }>;
    expect(policies).toHaveLength(1);
    const statements = policies[0]!.Properties.PolicyDocument.Statement;
    expect(statements.find((s) => s.Sid === 'AllowCloudWatchAlarms')).toMatchObject({
      Effect: 'Allow',
      Principal: { Service: 'cloudwatch.amazonaws.com' },
      Action: 'sns:Publish',
    });
    expect(JSON.stringify(statements)).toContain('aws:SecureTransport');
  });
  it('exports the alarm topic', () => {
    const outputs = (template.toJSON() as CloudFormationTemplate).Outputs ?? {};
    expect(outputs.BotAlarmTopicArn?.Export?.Name).toBe('TAK-Demo-AiInfra-BotAlarmTopicArn');
  });

  it('creates no Lambda and no custom resource when the provisioner is not enabled', () => {
    template.resourceCountIs('AWS::Lambda::Function', 0);
    template.resourceCountIs('AWS::CloudFormation::CustomResource', 0);
    expect(Object.keys((template.toJSON() as CloudFormationTemplate).Outputs ?? {})).not.toContain('ProvisionerFunctionArn');
  });

  it('exports the service, log group, secret prefix and config location', () => {
    const outputs = (template.toJSON() as CloudFormationTemplate).Outputs ?? {};
    for (const name of ['BotServiceArn', 'BotLogGroupName', 'BotSecretPrefix', 'ConfigObjectUri']) {
      expect(outputs[name]?.Export?.Name).toBe(`TAK-Demo-AiInfra-${name}`);
    }
    expect(outputs.BotSecretPrefix?.Value).toBe('TAK-Demo-AiInfra/bots');
  });
});

describe('optional settings', () => {
  it('notifies an existing topic and creates none when monitoring.alarmTopicArn is set', () => {
    const topic = 'arn:aws:sns:ap-southeast-2:123456789012:ops';
    const template = demoTemplate({ monitoring: { alarmTopicArn: topic, alarmEmail: 'ops@example.org' } });
    template.hasResourceProperties('AWS::CloudWatch::Alarm', { AlarmActions: [topic], OKActions: [topic] });
    template.resourceCountIs('AWS::SNS::Topic', 0);
    template.resourceCountIs('AWS::SNS::Subscription', 0);
  });
  it('subscribes an email address to the created topic only when monitoring.alarmEmail is set', () => {
    const template = demoTemplate({ monitoring: { alarmEmail: 'ops@example.org' } });
    template.resourceCountIs('AWS::SNS::Subscription', 1);
    template.hasResourceProperties('AWS::SNS::Subscription', { Protocol: 'email', Endpoint: 'ops@example.org' });
  });

  it('uses the host override and TLS server name only when set', () => {
    const template = demoTemplate({ takServer: { hostOverride: 'tak.internal.example', tlsServerName: 'ops.demo.tak.nz' } });
    template.hasResourceProperties('AWS::ECS::TaskDefinition', {
      ContainerDefinitions: [
        Match.objectLike({
          Environment: Match.arrayWith([
            Match.objectLike({ Name: 'TAK_HOST', Value: 'tak.internal.example' }),
            Match.objectLike({ Name: 'TAK_TLS_SERVER_NAME', Value: 'ops.demo.tak.nz' }),
          ]),
        }),
      ],
    });
    const defaults = JSON.stringify(demoTemplate().toJSON());
    expect(defaults).not.toContain('TAK_TLS_SERVER_NAME');
    expect(defaults).not.toContain('tak.internal.example');
  });

  it('is identical to a template with every optional block absent', () => {
    const { provisioner, monitoring, takServer, ...rest } = demoConfig({ provisioner: {}, monitoring: {}, takServer: {} });
    void provisioner; void monitoring; void takServer;
    expect(demoTemplate().toJSON()).toEqual(synth(rest as typeof rest & { stackName: string }, 'ap-southeast-2').template.toJSON());
  });

  it('has no Bedrock permissions and warns when the allow-lists are empty', () => {
    const { app, template } = synth(demoConfig({ bedrock: { region: 'ap-southeast-2', agentIds: [], knowledgeBaseIds: [] } }), 'ap-southeast-2');
    const statements = roleStatements(template, 'BotServiceBotTaskRole');
    expect(statements.flatMap((s) => asList(s.Action)).filter((a) => a.startsWith('bedrock:'))).toEqual([]);
    const messages = app.synth().stacks.flatMap((s) => s.messages).map((m) => m.entry.data as string);
    expect(messages.some((m) => /bedrock\.agentIds, bedrock\.agentRuntimeIds and bedrock\.knowledgeBaseIds are empty/.test(m))).toBe(true);
  });

  it('rejects a desired count of 2', () => {
    const config = demoConfig({ ecs: { ...demoConfig().ecs, desiredCount: 2 } });
    expect(() => validateBotConfig(config)).toThrow(/desired count must be 0 or 1/);
    expect(() => new AiInfraStack(CDKTestHelper.createTestApp(), 'TAK-Demo-AiInfra', {
      environment: 'dev-test',
      envConfig: config,
      env: { account: ACCOUNT, region: 'ap-southeast-2' },
    })).toThrow(/desired count must be 0 or 1/);
  });

  it('treats missing data as not breaching when no task is wanted', () => {
    demoTemplate({ ecs: { ...demoConfig().ecs, desiredCount: 0 } }).hasResourceProperties('AWS::CloudWatch::Alarm', {
      TreatMissingData: 'notBreaching',
    });
  });

  it('validates the optional settings', () => {
    expect(() => validateBotConfig(demoConfig({ monitoring: { alarmTopicArn: 'not-an-arn' } }))).toThrow(/alarmTopicArn/);
    expect(() => validateBotConfig(demoConfig({ monitoring: { alarmEmail: 'not an email' } }))).toThrow(/alarmEmail/);
    expect(() => validateBotConfig(demoConfig({ takServer: { hostOverride: 'bad host' } }))).toThrow(/hostOverride/);
    expect(() => validateBotConfig(demoConfig({ provisioner: { authentikTokenSecretArn: 'x' } }))).toThrow(/authentikTokenSecretArn/);
  });

});
