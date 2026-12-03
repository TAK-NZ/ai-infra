/**
 * Test suite for the Bedrock action group Lambda constructs
 */
import { RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as kms from 'aws-cdk-lib/aws-kms';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { BedrockArcGisLambda } from '../../../lib/constructs/bedrock-arcgis-lambda';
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

  test('lets Bedrock invoke it', () => {
    const { stack } = newStack();
    new BedrockGeoJsonLambda(stack, 'GeoJson');
    Template.fromStack(stack).hasResourceProperties('AWS::Lambda::Permission', {
      Action: 'lambda:InvokeFunction',
      Principal: 'bedrock.amazonaws.com',
    });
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

  test('lets Bedrock invoke it', () => {
    const { stack, key } = newStack();
    new BedrockArcGisLambda(stack, 'ArcGis', { kmsKey: key });
    Template.fromStack(stack).hasResourceProperties('AWS::Lambda::Permission', {
      Action: 'lambda:InvokeFunction',
      Principal: 'bedrock.amazonaws.com',
    });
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
