/**
 * Dynamic context override utilities for AiInfra
 * Simplified flat parameter system for command-line context overrides
 */
import * as cdk from 'aws-cdk-lib';
import { ContextEnvironmentConfig } from '../stack-config';

export function applyContextOverrides(
  app: cdk.App,
  baseConfig: ContextEnvironmentConfig
): ContextEnvironmentConfig {
  const topLevelOverrides = {
    stackName: app.node.tryGetContext('stackName'),
    usePreBuiltImages: parseContextBoolean(app.node.tryGetContext('usePreBuiltImages')),
  };

  const agentIds = parseContextList(app.node.tryGetContext('bedrockAgentIds'));
  const agentRuntimeIds = parseContextList(app.node.tryGetContext('bedrockAgentRuntimeIds'));
  const knowledgeBaseIds = parseContextList(app.node.tryGetContext('bedrockKnowledgeBaseIds'));

  const bedrockKnowledgeBases = parseContextList(app.node.tryGetContext('bedrockKnowledgeBases'));
  const base = baseConfig.bedrockStack;

  return {
    ...baseConfig,
    ...Object.fromEntries(Object.entries(topLevelOverrides).filter(([_, v]) => v !== undefined)),
    ecs: {
      ...baseConfig.ecs,
      desiredCount: parseContextNumber(app.node.tryGetContext('desiredCount')) ?? baseConfig.ecs.desiredCount,
    },
    bot: {
      ...baseConfig.bot,
      imageTag: app.node.tryGetContext('botImageTag') ?? baseConfig.bot?.imageTag,
    },
    provisioner: {
      ...baseConfig.provisioner,
      enabled: parseContextBoolean(app.node.tryGetContext('provisionerEnabled')) ?? baseConfig.provisioner?.enabled,
      authentikTokenSecretArn:
        app.node.tryGetContext('provisionerAuthentikTokenSecretArn') ?? baseConfig.provisioner?.authentikTokenSecretArn,
      groupPrefix: stringOrUndefined(app.node.tryGetContext('provisionerGroupPrefix')) ?? baseConfig.provisioner?.groupPrefix,
      revision: stringOrUndefined(app.node.tryGetContext('provisionerRevision')) ?? baseConfig.provisioner?.revision,
    },
    monitoring: {
      ...baseConfig.monitoring,
      alarmTopicArn: app.node.tryGetContext('alarmTopicArn') ?? baseConfig.monitoring?.alarmTopicArn,
      // An empty value means unset: an unset repository variable expands to an empty string in a workflow
      alarmEmail: nonEmptyString(app.node.tryGetContext('alarmEmail')) ?? baseConfig.monitoring?.alarmEmail,
    },
    takServer: {
      ...baseConfig.takServer,
      hostOverride: app.node.tryGetContext('takServerHostOverride') ?? baseConfig.takServer?.hostOverride,
      // An empty value means unset, like alarmEmail: an unset repository variable expands to an empty string
      tlsServerName: nonEmptyString(app.node.tryGetContext('takServerTlsServerName')) ?? baseConfig.takServer?.tlsServerName,
    },
    bedrock: {
      ...baseConfig.bedrock,
      region: app.node.tryGetContext('bedrockRegion') ?? baseConfig.bedrock?.region,
      agentIds: agentIds ?? baseConfig.bedrock?.agentIds,
      agentRuntimeIds: agentRuntimeIds ?? baseConfig.bedrock?.agentRuntimeIds,
      knowledgeBaseIds: knowledgeBaseIds ?? baseConfig.bedrock?.knowledgeBaseIds,
    },
    bedrockStack: {
      ...base,
      enabled: parseContextBoolean(app.node.tryGetContext('bedrockStackEnabled')) ?? base?.enabled,
      allowSameRegion: parseContextBoolean(app.node.tryGetContext('bedrockStackAllowSameRegion')) ?? base?.allowSameRegion,
      knowledgeBases: bedrockKnowledgeBases ?? base?.knowledgeBases,
      // An empty value means unset, like alarmEmail
      knowledgeBaseNameSuffix:
        nonEmptyString(app.node.tryGetContext('bedrockKnowledgeBaseNameSuffix')) ?? base?.knowledgeBaseNameSuffix,
      removalPolicy: stringOrUndefined(app.node.tryGetContext('bedrockStackRemovalPolicy')) ?? base?.removalPolicy,
      agentRuntime: {
        ...base?.agentRuntime,
        enabled: parseContextBoolean(app.node.tryGetContext('agentRuntimeEnabled')) ?? base?.agentRuntime?.enabled,
        modelId: nonEmptyString(app.node.tryGetContext('agentRuntimeModelId')) ?? base?.agentRuntime?.modelId,
        knowledgeBaseResults:
          parseContextNumber(app.node.tryGetContext('agentRuntimeKnowledgeBaseResults')) ?? base?.agentRuntime?.knowledgeBaseResults,
      },
      documentsBucket: {
        ...base?.documentsBucket,
        versioned: parseContextBoolean(app.node.tryGetContext('bedrockDocumentsVersioned')) ?? base?.documentsBucket?.versioned,
        autoDeleteObjects:
          parseContextBoolean(app.node.tryGetContext('bedrockDocumentsAutoDelete')) ?? base?.documentsBucket?.autoDeleteObjects,
      },
      arcgis: {
        ...base?.arcgis,
        secretName: stringOrUndefined(app.node.tryGetContext('bedrockArcgisSecretName')) ?? base?.arcgis?.secretName,
      },
    },
  };
}

/**
 * Parse context value to number, handling string inputs from CLI
 */
export function parseContextNumber(value: any): number | undefined {
  if (value === undefined || value === null) return undefined;
  const parsed = typeof value === 'string' ? parseInt(value, 10) : value;
  return isNaN(parsed) ? undefined : parsed;
}

/**
 * Parse context value to boolean, handling string inputs from CLI
 */
export function parseContextBoolean(value: any): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    return value.toLowerCase() === 'true';
  }
  return undefined;
}

/**
 * Parse a comma separated string (CLI) or an array (cdk.json) to a list of trimmed, non-empty strings.
 * An empty string yields an empty list, so a CLI override can clear a list.
 */
export function parseContextList(value: any): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : undefined;
  if (items === undefined) return undefined;
  return items.map((item) => String(item).trim()).filter((item) => item.length > 0);
}

function stringOrUndefined(value: any): string | undefined {
  return value === undefined || value === null ? undefined : String(value);
}
function nonEmptyString(value: any): string | undefined {
  const text = stringOrUndefined(value);
  return text === undefined || text.trim() === '' ? undefined : text.trim();
}
