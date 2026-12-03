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
