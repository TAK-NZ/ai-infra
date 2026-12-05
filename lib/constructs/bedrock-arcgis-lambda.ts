import * as cdk from 'aws-cdk-lib';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as path from 'path';
import { Construct } from 'constructs';
import { DEFAULT_ARCGIS_SECRET_NAME } from '../utils/constants';

interface BedrockArcGisLambdaProps {
  kmsKey: kms.IKey;
  /** Secret name. Defaults to DEFAULT_ARCGIS_SECRET_NAME. */
  secretName?: string;
  removalPolicy?: cdk.RemovalPolicy;
}

export class BedrockArcGisLambda extends Construct {
  public readonly fn: lambda.Function;
  public readonly secret: secretsmanager.Secret;

  constructor(scope: Construct, id: string, props: BedrockArcGisLambdaProps) {
    super(scope, id);

    // The secret is created with placeholder values. The operator sets the real ArcGIS
    // credentials after the first deploy.
    this.secret = new secretsmanager.Secret(this, 'ArcGisCredentials', {
      secretName: props.secretName ?? DEFAULT_ARCGIS_SECRET_NAME,
      description: 'ArcGIS OAuth2 client credentials for Bedrock geocode Lambda',
      encryptionKey: props.kmsKey,
      secretObjectValue: {
        clientId: cdk.SecretValue.unsafePlainText('REPLACE_ME'),
        clientSecret: cdk.SecretValue.unsafePlainText('REPLACE_ME'),
      },
    });

    if (props.removalPolicy !== undefined) {
      this.secret.applyRemovalPolicy(props.removalPolicy);
    }

    this.fn = new lambda.Function(this, 'Fn', {
      runtime: lambda.Runtime.PYTHON_3_12,
      code: lambda.Code.fromAsset(path.join(__dirname, '../../lambda/arcgis-geocode'), {
        exclude: ['__pycache__', '*.pyc'],
      }),
      handler: 'index.handler',
      timeout: cdk.Duration.seconds(15),
      memorySize: 256,
      description: 'Bedrock Agent action group: ArcGIS forward and reverse geocoding',
      environment: {
        ARCGIS_SECRET_ARN: this.secret.secretArn,
      },
    });

    this.secret.grantRead(this.fn);
    props.kmsKey.grantDecrypt(this.fn);

    this.fn.addPermission('BedrockInvoke', {
      principal: new iam.ServicePrincipal('bedrock.amazonaws.com'),
      action: 'lambda:InvokeFunction',
    });
  }
}
