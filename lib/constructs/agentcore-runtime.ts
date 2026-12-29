import * as cdk from 'aws-cdk-lib';
import * as bedrockagentcore from 'aws-cdk-lib/aws-bedrockagentcore';
import * as ecr_assets from 'aws-cdk-lib/aws-ecr-assets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as path from 'path';
import { Construct } from 'constructs';
import { AGENT_RUNTIME_IDLE_SECONDS, DEFAULT_AGENT_MODEL_ID, DEFAULT_KNOWLEDGE_BASE_RESULTS } from '../utils/constants';

export interface AgentCoreRuntimeProps {
  /** Environment name of the stack, for the runtime name (`TAK-Demo` gives `relay_Demo`) */
  stackName: string;
  /** Inference profile or model id of the agent. Defaults to DEFAULT_AGENT_MODEL_ID. */
  modelId?: string;
  /** Knowledge base ids the agent searches (tokens are fine) */
  knowledgeBaseIds: string[];
  /** Passages the knowledge base search returns. Defaults to DEFAULT_KNOWLEDGE_BASE_RESULTS. */
  knowledgeBaseResults?: number;
  geoJsonLambda: lambda.IFunction;
  arcGisLambda: lambda.IFunction;
  cloudTakLambda: lambda.IFunction;
}

/**
 * The RELAY agent as an AgentCore Runtime: the container of `agent/` (a Strands agent) with the three tool Lambdas
 * and the knowledge bases of this stack. The bot calls it with `InvokeAgentRuntime` on the DEFAULT endpoint.
 *
 * The container runs linux/arm64, which is the only platform AgentCore Runtime accepts.
 */
export class AgentCoreRuntime extends Construct {
  public readonly runtime: bedrockagentcore.CfnRuntime;
  public readonly role: iam.Role;

  constructor(scope: Construct, id: string, props: AgentCoreRuntimeProps) {
    super(scope, id);
    const stack = cdk.Stack.of(this);
    const modelId = props.modelId ?? DEFAULT_AGENT_MODEL_ID;

    const asset = new ecr_assets.DockerImageAsset(this, 'AgentImage', {
      // agent/ is its own build context: the code, the Dockerfile and the system prompt
      directory: path.join(__dirname, '../../agent'),
      platform: ecr_assets.Platform.LINUX_ARM64,
      exclude: ['**/__pycache__', '**/*.pyc'],
    });

    this.role = new iam.Role(this, 'Role', {
      description: 'Execution role of the RELAY agent in AgentCore Runtime',
      assumedBy: new iam.ServicePrincipal('bedrock-agentcore.amazonaws.com', {
        conditions: {
          StringEquals: { 'aws:SourceAccount': stack.account },
          ArnLike: { 'aws:SourceArn': `arn:${stack.partition}:bedrock-agentcore:${stack.region}:${stack.account}:*` },
        },
      }),
    });
    asset.repository.grantPull(this.role);

    const logGroups = `arn:${stack.partition}:logs:${stack.region}:${stack.account}:log-group:/aws/bedrock-agentcore/runtimes`;
    this.role.addToPrincipalPolicy(new iam.PolicyStatement({
      sid: 'Logs',
      actions: ['logs:DescribeLogStreams', 'logs:CreateLogGroup'],
      resources: [`${logGroups}/*`],
    }));
    this.role.addToPrincipalPolicy(new iam.PolicyStatement({
      sid: 'LogGroupsList',
      actions: ['logs:DescribeLogGroups'],
      resources: [`arn:${stack.partition}:logs:${stack.region}:${stack.account}:log-group:*`],
    }));
    this.role.addToPrincipalPolicy(new iam.PolicyStatement({
      sid: 'LogStreams',
      actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
      resources: [`${logGroups}/*:log-stream:*`],
    }));
    this.role.addToPrincipalPolicy(new iam.PolicyStatement({
      sid: 'Tracing',
      actions: ['xray:PutTraceSegments', 'xray:PutTelemetryRecords', 'xray:GetSamplingRules', 'xray:GetSamplingTargets'],
      resources: ['*'],
    }));
    this.role.addToPrincipalPolicy(new iam.PolicyStatement({
      sid: 'Metrics',
      actions: ['cloudwatch:PutMetricData'],
      resources: ['*'],
      conditions: { StringEquals: { 'cloudwatch:namespace': 'bedrock-agentcore' } },
    }));
    this.role.addToPrincipalPolicy(new iam.PolicyStatement({
      sid: 'WorkloadIdentity',
      actions: ['bedrock-agentcore:GetWorkloadAccessToken'],
      resources: [
        `arn:${stack.partition}:bedrock-agentcore:${stack.region}:${stack.account}:workload-identity-directory/default`,
        `arn:${stack.partition}:bedrock-agentcore:${stack.region}:${stack.account}:workload-identity-directory/default/workload-identity/*`,
      ],
    }));
    // The model is an inference profile of this account (au.*), which routes to the foundation model of any
    // region of its geography. The agent calls Converse, which is authorised as InvokeModel.
    this.role.addToPrincipalPolicy(new iam.PolicyStatement({
      sid: 'Model',
      actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream', 'bedrock:GetInferenceProfile'],
      resources: [
        `arn:${stack.partition}:bedrock:${stack.region}:${stack.account}:inference-profile/${modelId}`,
        `arn:${stack.partition}:bedrock:*::foundation-model/anthropic.*`,
      ],
    }));
    this.role.addToPrincipalPolicy(new iam.PolicyStatement({
      sid: 'KnowledgeBaseSearch',
      actions: ['bedrock:Retrieve'],
      resources: props.knowledgeBaseIds.map((knowledgeBaseId) =>
        `arn:${stack.partition}:bedrock:${stack.region}:${stack.account}:knowledge-base/${knowledgeBaseId}`),
    }));
    this.role.addToPrincipalPolicy(new iam.PolicyStatement({
      sid: 'Tools',
      actions: ['lambda:InvokeFunction'],
      resources: [props.geoJsonLambda.functionArn, props.arcGisLambda.functionArn, props.cloudTakLambda.functionArn],
    }));

    // AgentCore allows letters, digits and underscores, starting with a letter
    const runtimeName = `relay_${props.stackName}`.replace(/[^a-zA-Z0-9_]/g, '_');
    this.runtime = new bedrockagentcore.CfnRuntime(this, 'Runtime', {
      agentRuntimeName: runtimeName,
      description: 'RELAY, the TAK.NZ intelligence bot agent (Strands)',
      agentRuntimeArtifact: { containerConfiguration: { containerUri: asset.imageUri } },
      roleArn: this.role.roleArn,
      networkConfiguration: { networkMode: 'PUBLIC' },
      protocolConfiguration: 'HTTP',
      // A conversation is forgotten after 30 minutes idle
      lifecycleConfiguration: { idleRuntimeSessionTimeout: AGENT_RUNTIME_IDLE_SECONDS },
      environmentVariables: {
        MODEL_ID: modelId,
        KNOWLEDGE_BASE_IDS: cdk.Fn.join(',', props.knowledgeBaseIds),
        KNOWLEDGE_BASE_RESULTS: String(props.knowledgeBaseResults ?? DEFAULT_KNOWLEDGE_BASE_RESULTS),
        GEOJSON_LAMBDA_ARN: props.geoJsonLambda.functionArn,
        ARCGIS_LAMBDA_ARN: props.arcGisLambda.functionArn,
        CLOUDTAK_LAMBDA_ARN: props.cloudTakLambda.functionArn,
        SESSION_IDLE_SECONDS: String(AGENT_RUNTIME_IDLE_SECONDS),
      },
    });
    // The role policy must exist before the service checks the role
    this.runtime.node.addDependency(this.role);
  }
}
