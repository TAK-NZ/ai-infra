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
   * agents and knowledge bases the bot may call are listed here.
   */
  bedrock?: {
    region?: string;
    agentIds?: string[];
    knowledgeBaseIds?: string[];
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
    /** SNS topic the BotsNotReady alarm notifies. No action when unset. */
    alarmTopicArn?: string;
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
