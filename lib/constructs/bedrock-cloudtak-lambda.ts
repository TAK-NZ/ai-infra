import * as cdk from 'aws-cdk-lib';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as path from 'path';
import { Construct } from 'constructs';
import { DEFAULT_CLOUDTAK_SECRET_NAME } from '../utils/constants';
interface BedrockCloudTakLambdaProps {
  kmsKey: kms.IKey;
  /** Secret name. Defaults to DEFAULT_CLOUDTAK_SECRET_NAME. */
  secretName?: string;
  removalPolicy?: cdk.RemovalPolicy;
}
/**
 * RELAY agent tool: the live features of the broadcast channels of a CloudTAK (aircraft, vessels, weather and emergency alerts, avalanche
 * ratings, flood forecasts, fire detections). The Lambda reads CloudTAK with a token from a secret, and serves only the feeds of its own table.
 */
export class BedrockCloudTakLambda extends Construct {
  public readonly fn: lambda.Function;
  public readonly secret: secretsmanager.Secret;
  constructor(scope: Construct, id: string, props: BedrockCloudTakLambdaProps) {
    super(scope, id);
    // The secret is created with a placeholder. The operator sets the CloudTAK URL and one connection token per feed after the first deploy
    // (scripts/bedrock/create-cloudtak-feed-tokens.py): {"url": "...", "feeds": {"aircraft": {"connection": 3, "token": "etl...."}, ...}}
    this.secret = new secretsmanager.Secret(this, 'CloudTakCredentials', {
      secretName: props.secretName ?? DEFAULT_CLOUDTAK_SECRET_NAME,
      description: 'CloudTAK URL and one connection token per feed for the Bedrock broadcast feeds Lambda',
      encryptionKey: props.kmsKey,
      secretStringValue: cdk.SecretValue.unsafePlainText(JSON.stringify({ url: 'REPLACE_ME', feeds: {} })),
    });
    if (props.removalPolicy !== undefined) {
      this.secret.applyRemovalPolicy(props.removalPolicy);
    }
    this.fn = new lambda.Function(this, 'Fn', {
      runtime: lambda.Runtime.PYTHON_3_12,
      code: lambda.Code.fromAsset(path.join(__dirname, '../../lambda/cloudtak-feeds'), {
        exclude: ['__pycache__', '*.pyc'],
      }),
      handler: 'index.handler',
      // A feed can be 6,000 features in 6 pages of 1,000: the pages are read together, the JSON is parsed in memory
      timeout: cdk.Duration.seconds(45),
      memorySize: 512,
      description: 'RELAY agent tool: live features of the CloudTAK broadcast channels',
      environment: {
        CLOUDTAK_SECRET_ARN: this.secret.secretArn,
      },
    });
    this.secret.grantRead(this.fn);
    props.kmsKey.grantDecrypt(this.fn);
  }
}
