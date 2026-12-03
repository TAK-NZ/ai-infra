/**
 * Mock configurations for AiInfra testing
 */
import { ContextEnvironmentConfig } from '../../lib/stack-config';

/** Mirrors cdk.json context.dev-test */
export const mockDemoConfig: ContextEnvironmentConfig = {
  stackName: 'Demo',
  usePreBuiltImages: false,
  ecs: {
    taskCpu: 256,
    taskMemory: 512,
    desiredCount: 1,
    enableDetailedLogging: true,
    enableEcsExec: true
  },
  bot: {
    imageTag: 'latest',
    imageRevision: 1
  },
  bedrock: {
    region: 'ap-southeast-2',
    agentIds: ['DVZVXNLGEU', '1I0ZNUIYMJ'],
    knowledgeBaseIds: ['2FJXYNTYOF', 'CQMFKJIFTY']
  },
  bedrockStack: {
    enabled: true,
    knowledgeBases: ['nema-cdem'],
    removalPolicy: 'destroy',
    documentsBucket: { versioned: false, autoDeleteObjects: true }
  },
  general: {
    removalPolicy: 'destroy',
    enableDetailedLogging: true,
    enableContainerInsights: false
  },
  ecr: {
    imageRetentionCount: 5,
    scanOnPush: true
  }
};

export const mockProdConfig: ContextEnvironmentConfig = {
  stackName: 'Prod',
  usePreBuiltImages: true,
  ecs: {
    taskCpu: 256,
    taskMemory: 512,
    desiredCount: 1,
    enableDetailedLogging: false,
    enableEcsExec: false
  },
  bot: {
    imageTag: 'latest',
    imageRevision: 1
  },
  bedrock: {
    region: 'ap-southeast-2',
    agentIds: [],
    knowledgeBaseIds: []
  },
  bedrockStack: {
    enabled: true,
    knowledgeBases: ['nema-cdem', 'nzdf'],
    removalPolicy: 'retain',
    documentsBucket: { versioned: false, autoDeleteObjects: false }
  },
  general: {
    removalPolicy: 'retain',
    enableDetailedLogging: false,
    enableContainerInsights: false
  },
  ecr: {
    imageRetentionCount: 10,
    scanOnPush: true
  }
};
