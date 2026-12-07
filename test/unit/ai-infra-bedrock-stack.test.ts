import { Match } from 'aws-cdk-lib/assertions';
import { AiInfraBedrockStack } from '../../lib/ai-infra-bedrock-stack';
import { CDKTestHelper, CloudFormationResource, CloudFormationTemplate } from '../__helpers__/cdk-test-utils';
import { ACCOUNT, asList, bedrockConfig, roleStatements, synthBedrock } from '../__helpers__/stack-fixtures';
import { ContextEnvironmentConfig } from '../../lib/stack-config';
import { mockProdConfig } from '../__fixtures__/mock-configs';

const REGION = 'ap-southeast-2';

interface Profile {
  name: string;
  environment: 'prod' | 'dev-test';
  config: () => ContextEnvironmentConfig;
  stackName: string;
  kbs: string[];
  suffixes: string[];
  retain: boolean;
}

const profiles: Profile[] = [
  { name: 'dev-test', environment: 'dev-test', config: () => bedrockConfig(), stackName: 'Demo', kbs: ['nema-cdem'], suffixes: ['NemaCdem'], retain: false },
  { name: 'prod', environment: 'prod', config: () => ({ ...mockProdConfig }), stackName: 'Prod', kbs: ['nema-cdem'], suffixes: ['NemaCdem'], retain: true },
];

const resourcesOf = (template: CloudFormationTemplate, type: string): CloudFormationResource[] =>
  Object.values(template.Resources ?? {}).filter((r) => r.Type === type);

describe.each(profiles)('AiInfraBedrock stack, $name profile', ({ environment, config, stackName, kbs, suffixes, retain }) => {
  const { template } = synthBedrock(config(), REGION, environment);
  const json = template.toJSON() as CloudFormationTemplate;
  const stackId = `TAK-${stackName}-AiInfraBedrock`;
  const policy = retain ? 'Retain' : 'Delete';

  it('creates one KMS key with rotation and the alias', () => {
    template.resourceCountIs('AWS::KMS::Key', 1);
    template.hasResourceProperties('AWS::KMS::Key', { EnableKeyRotation: true });
    template.hasResourceProperties('AWS::KMS::Alias', { AliasName: `alias/${stackId}` });
  });

  it('creates one documents bucket encrypted with the stack key, with public access blocked and SSL only', () => {
    template.resourceCountIs('AWS::S3::Bucket', 1);
    template.hasResourceProperties('AWS::S3::Bucket', {
      BucketName: Match.absent(),
      BucketEncryption: {
        ServerSideEncryptionConfiguration: [
          {
            BucketKeyEnabled: true,
            ServerSideEncryptionByDefault: {
              SSEAlgorithm: 'aws:kms',
              KMSMasterKeyID: { 'Fn::GetAtt': [Match.stringLikeRegexp('^DocumentsKey'), 'Arn'] },
            },
          },
        ],
      },
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] },
    });
    template.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Effect: 'Deny', Condition: { Bool: { 'aws:SecureTransport': 'false' } } }),
        ]),
      },
    });
  });

  it('creates one vector bucket and one 1024-dimension index per knowledge base', () => {
    template.resourceCountIs('AWS::S3Vectors::VectorBucket', kbs.length);
    template.resourceCountIs('AWS::S3Vectors::Index', kbs.length);
    for (const name of kbs) {
      template.hasResourceProperties('AWS::S3Vectors::Index', { IndexName: name, Dimension: 1024 });
    }
  });

  it('creates one knowledge base and data source per name, reading only bedrock-kb/<name>/', () => {
    template.resourceCountIs('AWS::Bedrock::KnowledgeBase', kbs.length);
    template.resourceCountIs('AWS::Bedrock::DataSource', kbs.length);
    for (const name of kbs) {
      template.hasResourceProperties('AWS::Bedrock::KnowledgeBase', {
        Name: `${name}-s3v`,
        StorageConfiguration: Match.objectLike({ Type: 'S3_VECTORS' }),
      });
      template.hasResourceProperties('AWS::Bedrock::DataSource', {
        Name: `${name}-s3`,
        DataSourceConfiguration: {
          Type: 'S3',
          S3Configuration: {
            BucketArn: { 'Fn::GetAtt': [Match.stringLikeRegexp('^DocumentsBucket'), 'Arn'] },
            InclusionPrefixes: [`bedrock-kb/${name}/`],
          },
        },
      });
      const statements = roleStatements(template, `BedrockKnowledgeBase${name.replace(/-/g, '')}Role`);
      const get = statements.find((s) => asList(s.Action).includes('s3:GetObject'));
      expect(JSON.stringify(get?.Resource)).toContain(`/bedrock-kb/${name}/*`);
      for (const other of kbs.filter((k) => k !== name)) {
        expect(JSON.stringify(statements)).not.toContain(`bedrock-kb/${other}/`);
      }
      const decrypt = statements.find((s) => asList(s.Action).includes('kms:Decrypt'));
      expect(JSON.stringify(decrypt?.Resource)).toMatch(/DocumentsKey/);
    }
  });

  it('creates the three python3.12 Lambdas and the ArcGIS and CloudTAK secrets encrypted with the stack key', () => {
    template.resourceCountIs('AWS::Lambda::Function', 3 + (retain ? 0 : 1)); // dev-test adds the auto-delete provider
    const python = resourcesOf(json, 'AWS::Lambda::Function').filter((r) => r.Properties?.Runtime === 'python3.12');
    expect(python).toHaveLength(3);
    template.resourceCountIs('AWS::SecretsManager::Secret', 2);
    for (const name of ['tak-arcgis-credentials', 'tak-cloudtak-feeds']) {
      template.hasResourceProperties('AWS::SecretsManager::Secret', {
        Name: name,
        KmsKeyId: { 'Fn::GetAtt': [Match.stringLikeRegexp('^DocumentsKey'), 'Arn'] },
      });
    }
  });

  it('exports every output with the stack-prefixed name', () => {
    const outputs = json.Outputs ?? {};
    const expected = [
      'BedrockRegion',
      'BedrockDocumentsBucketName',
      'BedrockKmsKeyArn',
      'BedrockGeoJsonLambdaArn',
      'BedrockArcGisLambdaArn',
      'BedrockArcGisSecretArn',
      'BedrockCloudTakLambdaArn',
      'BedrockCloudTakSecretArn',
      ...suffixes.flatMap((s) => [`BedrockKb${s}Id`, `BedrockKb${s}DataSourceId`]),
    ];
    expect(Object.keys(outputs).sort()).toEqual([...expected].sort());
    for (const name of expected) {
      expect(outputs[name]?.Export?.Name).toBe(`${stackId}-${name}`);
    }
    expect(outputs.BedrockRegion?.Value).toBe(REGION);
    expect(outputs.BedrockRegion?.Description).toMatch(/cdk\.json bedrock\.region/);
    expect(outputs.BedrockRegion?.Description).toMatch(/bots\.yaml/);
    for (const s of suffixes) {
      expect(outputs[`BedrockKb${s}Id`]?.Description).toMatch(/knowledge base ID/);
    }
  });

  it('imports nothing from another stack', () => {
    expect(JSON.stringify(json)).not.toContain('Fn::ImportValue');
    expect(JSON.stringify(json)).not.toContain('BaseInfra');
  });

  it(`sets DeletionPolicy ${policy} on the bucket, key, secret and knowledge bases`, () => {
    for (const type of ['AWS::S3::Bucket', 'AWS::KMS::Key', 'AWS::SecretsManager::Secret', 'AWS::Bedrock::KnowledgeBase']) {
      const found = resourcesOf(json, type);
      expect(found.length).toBeGreaterThan(0);
      for (const resource of found) {
        expect(resource.DeletionPolicy).toBe(policy);
      }
    }
  });

  it('creates the auto-delete custom resource only when autoDeleteObjects is set', () => {
    template.resourceCountIs('Custom::S3AutoDeleteObjects', retain ? 0 : 1);
  });
});

describe('AiInfraBedrock stack options', () => {
  const withBlock = (block: NonNullable<ContextEnvironmentConfig['bedrockStack']>): ContextEnvironmentConfig =>
    bedrockConfig({ bedrockStack: { enabled: true, ...block } });

  it('enables versioning only when asked', () => {
    synthBedrock(withBlock({ knowledgeBases: [], documentsBucket: { versioned: true } }), REGION).template.hasResourceProperties(
      'AWS::S3::Bucket',
      { VersioningConfiguration: { Status: 'Enabled' } },
    );
    synthBedrock(withBlock({ knowledgeBases: [] }), REGION).template.hasResourceProperties('AWS::S3::Bucket', {
      VersioningConfiguration: Match.absent(),
    });
  });

  it('creates no knowledge base when the list is empty but keeps the Lambdas and the secret', () => {
    const { template } = synthBedrock(withBlock({ knowledgeBases: [] }), REGION);
    template.resourceCountIs('AWS::Bedrock::KnowledgeBase', 0);
    template.resourceCountIs('AWS::S3Vectors::VectorBucket', 0);
    template.resourceCountIs('AWS::SecretsManager::Secret', 2);
    expect(
      Object.values((template.toJSON() as CloudFormationTemplate).Resources ?? {}).filter(
        (r) => r.Type === 'AWS::Lambda::Function' && r.Properties?.Runtime === 'python3.12',
      ),
    ).toHaveLength(3);
  });

  it('creates one knowledge base, data source and output pair for each configured name', () => {
    const json = synthBedrock(withBlock({ knowledgeBases: ['nema-cdem', 'second-kb'] }), REGION).template.toJSON() as CloudFormationTemplate;
    expect(resourcesOf(json, 'AWS::Bedrock::KnowledgeBase')).toHaveLength(2);
    expect(resourcesOf(json, 'AWS::Bedrock::DataSource')).toHaveLength(2);
    for (const name of ['BedrockKbNemaCdemId', 'BedrockKbSecondKbId', 'BedrockKbSecondKbDataSourceId']) {
      expect(Object.keys(json.Outputs ?? {})).toContain(name);
    }
  });
  it('appends the knowledge base name suffix and keeps the index and folder name', () => {
    const { template } = synthBedrock(withBlock({ knowledgeBases: ['nema-cdem'], knowledgeBaseNameSuffix: 'demo' }), REGION);
    template.hasResourceProperties('AWS::Bedrock::KnowledgeBase', { Name: 'nema-cdem-s3v-demo' });
    template.hasResourceProperties('AWS::S3Vectors::Index', { IndexName: 'nema-cdem' });
  });
  it('rejects a bad knowledge base name suffix', () => {
    for (const bad of ['Demo', 'a_b', '-a', 'a--b', 'a'.repeat(21)]) {
      expect(() => synthBedrock(withBlock({ knowledgeBases: ['nema-cdem'], knowledgeBaseNameSuffix: bad }), REGION)).toThrow(/knowledgeBaseNameSuffix/);
    }
  });
  it('uses the configured secret names', () => {
    const { template } = synthBedrock(withBlock({ knowledgeBases: [], arcgis: { secretName: 'other-arcgis' }, cloudtak: { secretName: 'other-cloudtak' } }), REGION);
    template.hasResourceProperties('AWS::SecretsManager::Secret', { Name: 'other-arcgis' });
    template.hasResourceProperties('AWS::SecretsManager::Secret', { Name: 'other-cloudtak' });
  });

  it('falls back to general.removalPolicy when bedrockStack.removalPolicy is unset', () => {
    const config = bedrockConfig({
      general: { ...bedrockConfig().general, removalPolicy: 'RETAIN' },
      bedrockStack: { enabled: true, knowledgeBases: ['nzdf'] },
    });
    const json = synthBedrock(config, REGION).template.toJSON() as CloudFormationTemplate;
    expect(resourcesOf(json, 'AWS::S3::Bucket')[0]?.DeletionPolicy).toBe('Retain');
  });

  it('throws from the constructor for a bad knowledge base name', () => {
    expect(() => synthBedrock(withBlock({ knowledgeBases: ['Bad_Name'] }), REGION)).toThrow(/knowledgeBases entry/);
  });

  it('throws from the constructor for an unsupported region', () => {
    const config = withBlock({ knowledgeBases: ['nzdf'] });
    expect(() => synthBedrock({ ...config, bedrock: { region: 'ap-southeast-6' } }, 'ap-southeast-6')).toThrow(/Auckland/);
  });

  it('throws for an invalid environment or stack name', () => {
    expect(() => new AiInfraBedrockStack(CDKTestHelper.createTestApp(), 'x', {
      environment: 'dev-test',
      envConfig: bedrockConfig({ stackName: '1bad' }),
      env: { account: ACCOUNT, region: REGION },
    })).toThrow(/Invalid stack name/);
  });
});
