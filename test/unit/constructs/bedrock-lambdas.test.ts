/**
 * Test suite for the Bedrock action group Lambda constructs
 */
import { RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as kms from 'aws-cdk-lib/aws-kms';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { BedrockArcGisLambda } from '../../../lib/constructs/bedrock-arcgis-lambda';
import { BedrockCloudTakLambda } from '../../../lib/constructs/bedrock-cloudtak-lambda';
import { BedrockGeoJsonLambda } from '../../../lib/constructs/bedrock-geojson-lambda';
import { CDKTestHelper } from '../../__helpers__/cdk-test-utils';

function newStack(): { stack: Stack; key: kms.Key } {
  const stack = new Stack(CDKTestHelper.createTestApp(), 'TestStack', { env: { account: '123456789012', region: 'ap-southeast-2' } });
  return { stack, key: new kms.Key(stack, 'Key') };
}

describe('BedrockGeoJsonLambda construct', () => {
  test('creates a python3.12 function with 30 s timeout and 256 MB', () => {
    const { stack } = newStack();
    new BedrockGeoJsonLambda(stack, 'GeoJson');
    Template.fromStack(stack).hasResourceProperties('AWS::Lambda::Function', {
      Runtime: 'python3.12',
      Handler: 'index.handler',
      Timeout: 30,
      MemorySize: 256,
    });
  });

  test('has no resource policy: the runtime role invokes it with its own permission', () => {
    const { stack } = newStack();
    new BedrockGeoJsonLambda(stack, 'GeoJson');
    Template.fromStack(stack).resourceCountIs('AWS::Lambda::Permission', 0);
  });
});

describe('BedrockArcGisLambda construct', () => {
  test('creates a python3.12 function with 15 s timeout, 256 MB and the secret ARN', () => {
    const { stack, key } = newStack();
    new BedrockArcGisLambda(stack, 'ArcGis', { kmsKey: key });
    Template.fromStack(stack).hasResourceProperties('AWS::Lambda::Function', {
      Runtime: 'python3.12',
      Handler: 'index.handler',
      Timeout: 15,
      MemorySize: 256,
      Environment: { Variables: { ARCGIS_SECRET_ARN: Match.anyValue() } },
    });
  });

  test('has no resource policy: the runtime role invokes it with its own permission', () => {
    const { stack, key } = newStack();
    new BedrockArcGisLambda(stack, 'ArcGis', { kmsKey: key });
    Template.fromStack(stack).resourceCountIs('AWS::Lambda::Permission', 0);
  });

  test('encrypts the secret with the given key and uses the default secret name', () => {
    const { stack, key } = newStack();
    new BedrockArcGisLambda(stack, 'ArcGis', { kmsKey: key });
    const template = Template.fromStack(stack);
    template.resourceCountIs('AWS::SecretsManager::Secret', 1);
    template.hasResourceProperties('AWS::SecretsManager::Secret', {
      Name: 'tak-arcgis-credentials',
      KmsKeyId: { 'Fn::GetAtt': [Match.stringLikeRegexp('^Key'), 'Arn'] },
    });
  });

  test('uses the secret name from the props', () => {
    const { stack, key } = newStack();
    new BedrockArcGisLambda(stack, 'ArcGis', { kmsKey: key, secretName: 'my-arcgis' });
    Template.fromStack(stack).hasResourceProperties('AWS::SecretsManager::Secret', { Name: 'my-arcgis' });
  });

  test('applies the removal policy to the secret', () => {
    const { stack, key } = newStack();
    new BedrockArcGisLambda(stack, 'ArcGis', { kmsKey: key, removalPolicy: RemovalPolicy.RETAIN });
    Template.fromStack(stack).hasResource('AWS::SecretsManager::Secret', { DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain' });
  });

  test('lets the function read the secret and decrypt with the key', () => {
    const { stack, key } = newStack();
    new BedrockArcGisLambda(stack, 'ArcGis', { kmsKey: key });
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({ Action: Match.arrayWith(['secretsmanager:GetSecretValue']) }),
          Match.objectLike({ Action: 'kms:Decrypt' }),
        ]),
      },
    });
  });
});

describe('BedrockCloudTakLambda construct', () => {
  test('creates a python3.12 function with 45 s timeout, 512 MB and the secret ARN', () => {
    const { stack, key } = newStack();
    new BedrockCloudTakLambda(stack, 'CloudTak', { kmsKey: key });
    Template.fromStack(stack).hasResourceProperties('AWS::Lambda::Function', {
      Runtime: 'python3.12',
      Handler: 'index.handler',
      Timeout: 45,
      MemorySize: 512,
      Environment: { Variables: { CLOUDTAK_SECRET_ARN: Match.anyValue() } },
    });
  });
  test('has no resource policy: the runtime role invokes it with its own permission', () => {
    const { stack, key } = newStack();
    new BedrockCloudTakLambda(stack, 'CloudTak', { kmsKey: key });
    Template.fromStack(stack).resourceCountIs('AWS::Lambda::Permission', 0);
  });
  test('creates the secret with a placeholder and no feeds, encrypted with the given key, under the default or the given name', () => {
    const { stack, key } = newStack();
    new BedrockCloudTakLambda(stack, 'CloudTak', { kmsKey: key });
    new BedrockCloudTakLambda(stack, 'Other', { kmsKey: key, secretName: 'my-cloudtak', removalPolicy: RemovalPolicy.RETAIN });
    const template = Template.fromStack(stack);
    template.hasResourceProperties('AWS::SecretsManager::Secret', {
      Name: 'tak-cloudtak-feeds',
      KmsKeyId: { 'Fn::GetAtt': [Match.stringLikeRegexp('^Key'), 'Arn'] },
      GenerateSecretString: Match.absent(),
    });
    template.hasResource('AWS::SecretsManager::Secret', { Properties: { Name: 'my-cloudtak' }, DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain' });
    expect(JSON.stringify(template.toJSON())).toContain('{"url":"REPLACE_ME","feeds":{}}'.replace(/"/g, '\\"'));
  });
  test('lets the function read the secret and decrypt with the key, and nothing else', () => {
    const { stack, key } = newStack();
    new BedrockCloudTakLambda(stack, 'CloudTak', { kmsKey: key });
    const policies = Object.values(Template.fromStack(stack).findResources('AWS::IAM::Policy'));
    const actions = policies.flatMap((p) => (p.Properties.PolicyDocument.Statement as Array<{ Action: string | string[] }>).flatMap((s) => (Array.isArray(s.Action) ? s.Action : [s.Action])));
    expect(actions).toEqual(expect.arrayContaining(['secretsmanager:GetSecretValue', 'kms:Decrypt']));
    expect(actions.filter((a) => a.startsWith('secretsmanager:') && a !== 'secretsmanager:GetSecretValue' && a !== 'secretsmanager:DescribeSecret')).toEqual([]);
  });
});
