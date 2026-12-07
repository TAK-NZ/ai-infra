import * as cdk from 'aws-cdk-lib';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as path from 'path';
import { Construct } from 'constructs';

export class BedrockGeoJsonLambda extends Construct {
  public readonly fn: lambda.Function;

  constructor(scope: Construct, id: string) {
    super(scope, id);

    this.fn = new lambda.Function(this, 'Fn', {
      runtime: lambda.Runtime.PYTHON_3_12,
      code: lambda.Code.fromAsset(path.join(__dirname, '../../lambda/geojson-query'), {
        exclude: ['__pycache__', '*.pyc'],
      }),
      handler: 'index.handler',
      timeout: cdk.Duration.seconds(30),
      memorySize: 256,
      description: 'RELAY agent tools: query_geojson (fetch and spatially filter GeoJSON) and query_road_events (NZTA road closures, delays and road works)',
    });

  }
}
