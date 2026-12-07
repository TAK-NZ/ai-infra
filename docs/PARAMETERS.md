# ⚙ Configuration Guide

## **Configuration System Overview**

The TAK AI Infrastructure uses **AWS CDK context-based configuration** for consistent, version-controlled deployments. All configuration is stored in [`cdk.json`](../cdk.json) under the `context` section, in two profiles: `dev-test` for Demo and Test, and `prod`. Any value can be overridden on the command line with `--context key=value`. Optional settings are off when unset.

Select a profile with `--context envType=dev-test` or `--context envType=prod`.

The bots are not configured here. They are listed in `ai-infra/bots.yaml` in the BaseInfra config bucket, see [Bot configuration](CONFIG.md).

---

## **📋 Environment Configurations**

### **Development Environment (`dev-test`)**
```json
{
  "dev-test": {
    "stackName": "Demo",
    "usePreBuiltImages": false,
    "ecs": {
      "taskCpu": 256,
      "taskMemory": 512,
      "desiredCount": 1,
      "enableDetailedLogging": true,
      "enableEcsExec": true
    },
    "bot": {
      "imageTag": "latest",
      "imageRevision": 1
    },
    "bedrock": {
      "region": "ap-southeast-2",
      "agentRuntimeIds": [
        "relay_Demo-*"
      ]
    },
    "bedrockStack": {
      "enabled": true,
      "knowledgeBases": [
        "nema-cdem"
      ],
      "removalPolicy": "destroy",
      "documentsBucket": {
        "versioned": false,
        "autoDeleteObjects": true
      }
    },
    "general": {
      "removalPolicy": "destroy",
      "enableDetailedLogging": true,
      "enableContainerInsights": false
    },
    "ecr": {
      "imageRetentionCount": 5,
      "scanOnPush": true
    }
  }
}
```
### **Production Environment (`prod`)**
```json
{
  "prod": {
    "stackName": "Prod",
    "usePreBuiltImages": true,
    "ecs": {
      "taskCpu": 256,
      "taskMemory": 512,
      "desiredCount": 1,
      "enableDetailedLogging": false,
      "enableEcsExec": false
    },
    "bot": {
      "imageTag": "latest",
      "imageRevision": 1
    },
    "bedrock": {
      "region": "ap-southeast-2",
      "agentRuntimeIds": []
    },
    "bedrockStack": {
      "enabled": true,
      "knowledgeBases": [
        "nema-cdem"
      ],
      "removalPolicy": "retain",
      "documentsBucket": {
        "versioned": false,
        "autoDeleteObjects": false
      }
    },
    "general": {
      "removalPolicy": "retain",
      "enableDetailedLogging": false,
      "enableContainerInsights": false
    },
    "ecr": {
      "imageRetentionCount": 10,
      "scanOnPush": true
    }
  }
}
```

The `bedrock` block is the allow-list of agents and knowledge bases the bot role may call, and the region they are in. The `dev-test` lists hold the Demo IDs. Test uses its own IDs through context overrides (see `config/examples/test.cdk-context.json`). The `prod` lists stay empty until the agents exist.

The block `bedrockStack` (Bedrock stack settings) is not set in either profile and is off when unset. The Bedrock stack is created only when `bedrockStack.enabled` is true and `bedrock.region` differs from the TAK region, or is the same and `bedrockStack.allowSameRegion` is true.

---

## **🔧 Configuration Parameters**

### **Profile keys in `cdk.json`**

| Key | Default (`dev-test` / `prod`) | Effect |
|---|---|---|
| `stackName` | `Demo` / `Prod` | Environment part of the stack id `TAK-<stackName>-AiInfra` and of the import names |
| `usePreBuiltImages` | `false` / `true` | `true` pulls the image from the BaseInfra ECR repository. `false` builds `docker/ai-infra/Dockerfile` at deploy |
| `ecs.taskCpu`, `ecs.taskMemory` | 256, 512 | Fargate task size |
| `ecs.desiredCount` | 1 | 1 runs the bots, 0 stops them. The alarm treats missing data as breaching only when this is 1 |
| `ecs.enableDetailedLogging` | `true` / `false` | Log level `debug` when true, `info` otherwise |
| `ecs.enableEcsExec` | `true` / `false` | ECS Exec on the task |
| `bot.imageTag` | `latest` | Tag pulled when `usePreBuiltImages` is true |
| `bot.imageRevision` | `dev-test` 3, `prod` 1 | Part of the image tag `bot-<version>-r<imageRevision>` the build workflows push. Raise it to publish a new image without a package version change |
| `bedrock.region` | `ap-southeast-2` | Region in the IAM ARNs. Must match the `region` of each bot in the config |
| `bedrock.agentRuntimeIds` | `relay_Demo-*` / empty | AgentCore Runtime ids (the part of the ARN after `runtime/`, for example `relay_Demo-MqF77XD05K`) the task role may invoke with `bedrock-agentcore:InvokeAgentRuntime`, on the runtime and its endpoints. The validator checks the `agentRuntimeArn` of each bot against it. Empty means no Bedrock permission and a synth warning. An entry ending in `-*` (for example `relay_Demo-*`) allows every runtime of that name. Use it where the runtime is recreated, because each new runtime gets a new random suffix |
| `bedrockStack.enabled` | `true` / `true` | The `AiInfraBedrock` stack is created when this is true and `bedrock.region` differs from the TAK region. Unset means off |
| `bedrockStack.allowSameRegion` | unset (off) | Creates the stack although `bedrock.region` is the TAK region. For Demo, once its Bedrock resources moved out of `tak-infra` ([roadmap/DEMO-BEDROCK-MIGRATION.md](roadmap/DEMO-BEDROCK-MIGRATION.md)) |
| `bedrockStack.knowledgeBaseNameSuffix` | unset (no suffix) | Knowledge base name `<name>-s3v-<suffix>` instead of `<name>-s3v`. Lower-case letters, digits and single hyphens, at most 20 characters. For an account and region where `tak-infra` still has a knowledge base named `<name>-s3v`. Changing it replaces the knowledge base. An empty context value counts as unset |
| `bedrockStack.knowledgeBases` | `["nema-cdem"]` / `["nema-cdem"]` | Knowledge base names. One knowledge base, data source and output pair each |
| `bedrockStack.removalPolicy` | unset (`general.removalPolicy`) / `retain` | `destroy` or `retain` for the stack resources |
| `bedrockStack.documentsBucket.versioned` | `false` | Versioning of the documents bucket |
| `bedrockStack.documentsBucket.autoDeleteObjects` | `true` / `false` | Empties the bucket on delete. Needs removal policy `destroy` |
| `bedrockStack.arcgis.secretName` | unset (`tak-arcgis-credentials`) | Name of the ArcGIS secret |
| `bedrockStack.cloudtak.secretName` | unset (`tak-cloudtak-feeds`) | Name of the CloudTAK secret of the broadcast feeds tool: JSON with `url` and `feeds` (one connection token per feed), empty until the operator runs `scripts/bedrock/create-cloudtak-feed-tokens.py` |
| `bedrockStack.agentRuntime.enabled` | unset (off) | Creates the RELAY agent as an AgentCore Runtime (`relay_<stackName>`), built from `agent/`. Needs at least one knowledge base. See [roadmap/AGENTCORE-MIGRATION.md](roadmap/AGENTCORE-MIGRATION.md) |
| `bedrockStack.agentRuntime.modelId` | unset (`au.anthropic.claude-sonnet-5-5`) | Inference profile or model id of the agent. An empty context value counts as unset |
| `bedrockStack.agentRuntime.knowledgeBaseResults` | unset (8) | Passages the knowledge base search returns, 1 to 100 |
| `provisioner.enabled` | unset (off) | Creates the provisioner Lambda and custom resource |
| `provisioner.authentikTokenSecretArn` | unset | Secret with the Authentik token. Unset means the AuthInfra export `AuthentikAiInfraTokenArn` |
| `provisioner.groupPrefix` | `tak_` | Prefix of the Authentik group names. TAK Server strips it. Applies to the provisioner only |
| `provisioner.revision` | `unset` | Revision property of the custom resource. A new value re-runs the provisioner |
| `monitoring.alarmTopicArn` | unset | Existing SNS topic notified by the alarm. When unset, the stack creates the topic `TAK-<stackName>-AiInfra-Alarms` |
| `monitoring.alarmEmail` | unset (an empty context value counts as unset) | Email address subscribed to the topic the stack creates (the recipient must confirm the subscription). Ignored when `alarmTopicArn` is set |
| `takServer.hostOverride` | unset | Host to connect to instead of the TakInfra `TakServiceName` export |
| `takServer.tlsServerName` | unset (an empty context value counts as unset) | Name checked against the server certificate when it differs from the host. The certificate chain is still verified. Demo uses `takserver` |
| `general.removalPolicy` | `destroy` / `retain` | Removal policy for log groups |
| `general.enableDetailedLogging`, `general.enableContainerInsights` | `true`, `false` / `false`, `false` | Logging detail and Container Insights |
| `ecr.imageRetentionCount`, `ecr.scanOnPush` | 5, true / 10, true | ECR settings kept for parity with the sibling repositories |

**Fixed ECS service name.** The service is named `TAK-<stackName>-AiInfra-Bot` so the restart command in [CONFIG.md](CONFIG.md) works. CloudFormation cannot replace a resource that has a fixed name. A change that forces a replacement of the service (for example a different launch type or cluster) fails with a name conflict. Make that change by changing `serviceName` in `lib/constructs/bot-service.ts` in the same deploy, or by deleting the service first.

---

## **🚀 Runtime Configuration Overrides**

| Context key | Overrides |
|---|---|
| `stackName` | `stackName` |
| `usePreBuiltImages` | `usePreBuiltImages` |
| `desiredCount` | `ecs.desiredCount` |
| `botImageTag` | `bot.imageTag` |
| `bedrockRegion` | `bedrock.region` |
| `bedrockAgentRuntimeIds` | The list. Comma-separated string or JSON array |
| `bedrockStackEnabled` | `bedrockStack.enabled` |
| `bedrockStackAllowSameRegion` | `bedrockStack.allowSameRegion` |
| `bedrockKnowledgeBaseNameSuffix` | `bedrockStack.knowledgeBaseNameSuffix` |
| `bedrockKnowledgeBases` | `bedrockStack.knowledgeBases`. Comma-separated string or JSON array |
| `bedrockStackRemovalPolicy` | `bedrockStack.removalPolicy` |
| `bedrockDocumentsVersioned`, `bedrockDocumentsAutoDelete` | `bedrockStack.documentsBucket.*` |
| `bedrockArcgisSecretName` | `bedrockStack.arcgis.secretName` |
| `bedrockCloudtakSecretName` | `bedrockStack.cloudtak.secretName` |
| `agentRuntimeEnabled`, `agentRuntimeModelId`, `agentRuntimeKnowledgeBaseResults` | `bedrockStack.agentRuntime.*` |
| `provisionerEnabled` | `provisioner.enabled` |
| `provisionerAuthentikTokenSecretArn` | `provisioner.authentikTokenSecretArn` |
| `provisionerGroupPrefix` | `provisioner.groupPrefix` |
| `provisionerRevision` | `provisioner.revision`. The deploy workflows pass the GitHub run id |
| `alarmTopicArn`, `alarmEmail` | `monitoring.alarmTopicArn`, `monitoring.alarmEmail` |
| `takServerHostOverride`, `takServerTlsServerName` | `takServer.*` |

Invalid values (ARNs, host names, counts) fail validation at synth.

---

## **📦 Stack Names and `cdk deploy`**
With the Bedrock stack enabled, the app holds two stacks. `cdk deploy` and `cdk diff` without a name fail, and `cdk synth` writes the templates to the output directory instead of printing one. Name the stack: `TAK-<stackName>-AiInfra` or `TAK-<stackName>-AiInfraBedrock`. The workflows and `scripts/github/*.sh` do this.
## **📤 Exports of the Bedrock Stack**
Exported as `TAK-<stackName>-AiInfraBedrock-<Name>`: `BedrockRegion`, `BedrockDocumentsBucketName`, `BedrockKmsKeyArn`, `BedrockGeoJsonLambdaArn`, `BedrockArcGisLambdaArn`, `BedrockArcGisSecretArn`, `BedrockCloudTakLambdaArn`, `BedrockCloudTakSecretArn`, `BedrockKb<Name>Id`, `BedrockKb<Name>DataSourceId`. Nothing imports them. See [ARCHITECTURE.md](ARCHITECTURE.md).
## **🐳 Container Environment**

Set by the stack. Required: `CONFIG_BUCKET`, `CONFIG_KEY`, `SECRET_PREFIX`, `TAK_HOST`, `ENVIRONMENT_NAME`. Optional: `TAK_COT_PORT` (8089), `TAK_ENROLL_PORT` (8446), `TAK_API_PORT` (8443), `TAK_TLS_SERVER_NAME`, `KMS_KEY_ARN`, `LOG_LEVEL` (`info`), `HEARTBEAT_FILE` (`/tmp/ai-infra-heartbeat`).

## **📥 Imports**

| From | Export |
|---|---|
| BaseInfra | `VpcId`, `VpcCidrIpv4`, `SubnetPrivateA`, `SubnetPrivateB`, `EcsClusterArn`, `EcsClusterName`, `EcrArtifactsRepoArn`, `KmsKeyArn`, `S3EnvConfigArn` |
| TakInfra | `TakServiceName` |
| AuthInfra (provisioner only) | `AuthentikUrl` (exists), `AuthentikAiInfraTokenArn` (from the AuthInfra blueprint, see the [follow-up](follow-ups/AUTH-INFRA-REQUIREMENTS.md); set `provisioner.authentikTokenSecretArn` for an AuthInfra without it) |
