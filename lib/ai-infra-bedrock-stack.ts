import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { StackProps } from 'aws-cdk-lib';
import { ContextEnvironmentConfig } from './stack-config';
import { validateEnvType, validateStackName, validateBedrockStackConfig } from './utils/validation';
import { knowledgeBaseOutputSuffix, bedrockStackId } from './utils/bedrock-stack';
import { BedrockDocuments } from './constructs/bedrock-documents';
import { BedrockKnowledgeBase } from './constructs/bedrock-knowledge-base';
import { BedrockGeoJsonLambda } from './constructs/bedrock-geojson-lambda';
import { BedrockArcGisLambda } from './constructs/bedrock-arcgis-lambda';
import { BedrockCloudTakLambda } from './constructs/bedrock-cloudtak-lambda';
import { AgentCoreRuntime } from './constructs/agentcore-runtime';
import { registerBedrockOutputs, BedrockKnowledgeBaseOutput } from './outputs';

export interface AiInfraBedrockStackProps extends StackProps {
  environment: 'prod' | 'dev-test';
  envConfig: ContextEnvironmentConfig;
}

/**
 * Bedrock resources for the TAK-GPT bots: a documents bucket and KMS key, one S3 Vectors knowledge
 * base per configured name, and the three action group Lambdas (GeoJSON query, ArcGIS geocode, CloudTAK
 * broadcast feeds) with the ArcGIS and CloudTAK credentials secrets. The stack lives in bedrock.region, which can differ from the TAK
 * region. It imports nothing from BaseInfra or any other stack.
 *
 * The RELAY agent is an AgentCore Runtime (`bedrockStack.agentRuntime`), created by this stack when it is enabled.
 * Bedrock Agents Classic is retired, so no agent is created by a script any more.
 */
export class AiInfraBedrockStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: AiInfraBedrockStackProps) {
    super(scope, id, {
      ...props,
      description: 'TAK AI Layer - Bedrock resources for the TAK-GPT bots',
    });

    validateEnvType(props.environment);
    validateStackName(props.envConfig.stackName);
    validateBedrockStackConfig(props.envConfig);

    const { envConfig } = props;
    const block = envConfig.bedrockStack;
    const removalPolicy =
      (block?.removalPolicy ?? envConfig.general.removalPolicy).toLowerCase() === 'retain'
        ? cdk.RemovalPolicy.RETAIN
        : cdk.RemovalPolicy.DESTROY;
    const stackId = bedrockStackId(envConfig.stackName);

    const documents = new BedrockDocuments(this, 'Documents', {
      stackName: envConfig.stackName,
      removalPolicy,
      versioned: block?.documentsBucket?.versioned === true,
      autoDeleteObjects: block?.documentsBucket?.autoDeleteObjects === true,
    });

    const knowledgeBases: BedrockKnowledgeBaseOutput[] = [];
    for (const name of block?.knowledgeBases ?? []) {
      const knowledgeBase = new BedrockKnowledgeBase(this, `BedrockKnowledgeBase-${name}`, {
        name,
        nameSuffix: block?.knowledgeBaseNameSuffix,
        sourceBucket: documents.bucket,
        sourceBucketKey: documents.key,
        removalPolicy,
      });
      knowledgeBases.push({
        name,
        outputSuffix: knowledgeBaseOutputSuffix(name),
        knowledgeBaseId: knowledgeBase.knowledgeBase.attrKnowledgeBaseId,
        dataSourceId: knowledgeBase.dataSource.attrDataSourceId,
      });
    }

    const geoJsonLambda = new BedrockGeoJsonLambda(this, 'BedrockGeoJsonLambda');
    const arcGisLambda = new BedrockArcGisLambda(this, 'BedrockArcGisLambda', {
      kmsKey: documents.key,
      secretName: block?.arcgis?.secretName,
      removalPolicy,
    });
    const cloudTakLambda = new BedrockCloudTakLambda(this, 'BedrockCloudTakLambda', {
      kmsKey: documents.key,
      secretName: block?.cloudtak?.secretName,
      removalPolicy,
    });

    let agentRuntime: AgentCoreRuntime | undefined;
    if (block?.agentRuntime?.enabled === true) {
      agentRuntime = new AgentCoreRuntime(this, 'AgentRuntime', {
        stackName: envConfig.stackName,
        modelId: block.agentRuntime.modelId,
        knowledgeBaseIds: knowledgeBases.map((kb) => kb.knowledgeBaseId),
        knowledgeBaseResults: block.agentRuntime.knowledgeBaseResults,
        geoJsonLambda: geoJsonLambda.fn,
        arcGisLambda: arcGisLambda.fn,
        cloudTakLambda: cloudTakLambda.fn,
      });
    }
    registerBedrockOutputs({
      stack: this,
      stackId,
      region: this.region,
      documentsBucketName: documents.bucket.bucketName,
      kmsKeyArn: documents.key.keyArn,
      geoJsonLambdaArn: geoJsonLambda.fn.functionArn,
      arcGisLambdaArn: arcGisLambda.fn.functionArn,
      arcGisSecretArn: arcGisLambda.secret.secretArn,
      cloudTakLambdaArn: cloudTakLambda.fn.functionArn,
      cloudTakSecretArn: cloudTakLambda.secret.secretArn,
      knowledgeBases,
      ...(agentRuntime ? { agentRuntime: { arn: agentRuntime.runtime.attrAgentRuntimeArn, id: agentRuntime.runtime.attrAgentRuntimeId } } : {}),
    });
  }
}
