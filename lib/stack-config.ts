/**
 * Context-based configuration interface matching the cdk.json context profiles.
 * The stack uses it directly, without further transformation.
 */
export interface ContextEnvironmentConfig {
  stackName: string;
  /** Pull the bot image from the BaseInfra ECR repository instead of building it locally */
  usePreBuiltImages: boolean;
  ecs: {
    /** Fargate task CPU units */
    taskCpu: number;
    /** Fargate task memory in MiB */
    taskMemory: number;
    /** 0 or 1: the service is a single task, one TAK connection per enabled bot */
    desiredCount: number;
    enableDetailedLogging: boolean;
    enableEcsExec?: boolean;
  };
  bot?: {
    /** Image tag pulled when usePreBuiltImages is true */
    imageTag?: string;
    /**
     * Revision of the image the build workflows push (tag `bot-<version>-r<imageRevision>`).
     * Bump it to publish a new image without changing the package version.
     */
    imageRevision?: number;
  };
  /**
   * Allow-list for IAM. The bot config in S3 is not visible at synth time, so the
   * runtimes the bot may call are listed here.
   */
  bedrock?: {
    region?: string;
    /**
     * AgentCore Runtime ids (the part of the runtime ARN after `runtime/`) the bots may invoke. An entry ending
     * in `-*` allows every runtime of that name.
     */
    agentRuntimeIds?: string[];
  };
  /**
   * Bedrock resources for the bots (knowledge bases, action Lambdas, documents bucket) in the
   * separate TAK-<stackName>-AiInfraBedrock stack. The stack is created only when `enabled` is true
   * and bedrock.region differs from the TAK region. Off when unset. The stack region comes from
   * bedrock.region.
   */
  bedrockStack?: {
    /** Create the AiInfraBedrock stack. Off when unset. */
    enabled?: boolean;
    /**
     * Create the stack although bedrock.region is the TAK region. Off when unset. Needed where the
     * Bedrock resources moved out of TakInfra into this stack (Demo).
     */
    allowSameRegion?: boolean;
    /** Knowledge base names: 3 to 63 lower-case letters, digits and hyphens. One knowledge base and data source each. */
    knowledgeBases?: string[];
    /**
     * Appended to the Bedrock knowledge base name (`<name>-s3v-<suffix>`). Off when unset. Use it where TakInfra
     * still has a knowledge base named `<name>-s3v` in the same account and region. Changing it replaces the
     * knowledge base, so set it before the first deploy.
     */
    knowledgeBaseNameSuffix?: string;
    /** 'destroy' or 'retain'. Falls back to general.removalPolicy when unset. */
    removalPolicy?: string;
    documentsBucket?: {
      /** Keep object versions in the documents bucket. Off when unset. */
      versioned?: boolean;
      /** Empty the bucket when the stack is deleted. Off when unset, needs a destroy removal policy. */
      autoDeleteObjects?: boolean;
    };
    arcgis?: {
      /** Name of the Secrets Manager secret holding the ArcGIS credentials. Defaults to 'tak-arcgis-credentials'. */
      secretName?: string;
    };
    cloudtak?: {
      /** Name of the Secrets Manager secret holding the CloudTAK URL and API token of the broadcast feeds tool. Defaults to 'tak-cloudtak-feeds'. */
      secretName?: string;
    };
    /**
     * The RELAY agent as an AgentCore Runtime. Off when unset. Needs at least one knowledge base.
     */
    agentRuntime?: {
      enabled?: boolean;
      /** Inference profile or model id. Defaults to au.anthropic.claude-sonnet-5-5. */
      modelId?: string;
      /** Passages returned by the knowledge base search, 1 to 100. Defaults to 8. */
      knowledgeBaseResults?: number;
    };
  };
  /**
   * Deploy-time Authentik account provisioning (custom resource and Lambda).
   * Off when unset: no Lambda and no custom resource are created.
   */
  provisioner?: {
    enabled?: boolean;
    /** Secret holding the scoped Authentik API token. Defaults to the AuthInfra AuthentikAiInfraTokenArn export. */
    authentikTokenSecretArn?: string;
    /** Prefix of the Authentik group names. TAK Server strips it. Defaults to 'tak_'. */
    groupPrefix?: string;
    /**
     * Value of the custom resource's Revision property. The S3 config is not part of the template,
     * so a new value is what makes CloudFormation run the provisioner again. Defaults to 'unset'.
     */
    revision?: string;
  };
  monitoring?: {
    /** Existing SNS topic the BotsNotReady alarm notifies. The stack creates its own topic when unset. */
    alarmTopicArn?: string;
    /** Email address subscribed to the topic the stack creates. No subscription when unset. Ignored with alarmTopicArn. */
    alarmEmail?: string;
  };
  /** Overrides for how the bot reaches TAK Server. Both unset means the TakInfra service name. */
  takServer?: {
    /** Host to connect to instead of the TakServiceName export */
    hostOverride?: string;
    /** Server name checked against the TAK Server certificate when it differs from the host */
    tlsServerName?: string;
  };
  general: {
    removalPolicy: string;
    enableDetailedLogging: boolean;
    enableContainerInsights: boolean;
  };
  ecr: {
    imageRetentionCount: number;
    scanOnPush: boolean;
  };
}
