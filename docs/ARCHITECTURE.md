# Architecture Documentation

What this repository deploys today. For the reasons behind the design see [DESIGN.md](DESIGN.md). The bot stack and the Bedrock stack have run on Test; see [OPEN-POINTS.md](OPEN-POINTS.md) for what was verified and what was not.

## System Architecture

```
          TAK region (Auckland, Portland for Test)                       Bedrock region (Sydney)
 ┌───────────────────────────────────────────────────┐        ┌────────────────────────────────────┐
 │ TAK Server (tak-infra)                            │        │ TAK-<n>-AiInfraBedrock             │
 │   8089 CoT (mTLS)  8446 enrollment  8443 API      │        │   knowledge bases (S3 Vectors)     │
 │        ▲                  ▲                       │        │   documents bucket + KMS key       │
 │        │                  │                       │        │   action Lambdas + ArcGIS secret   │
 │ ┌──────┴──────────────────┴────────┐   AgentCore  │        │   AgentCore Runtime (RELAY agent)  │
 │ │ TAK-<n>-AiInfra: bot service     │──────────────┼───────►│                                    │
 │ │ Fargate, one task, all bots      │              │        └────────────────────────────────────┘
 │ └──────┬──────────────┬────────────┘              │
 │  S3 bots.yaml   Secrets Manager (password, cert)  │        Provisioner Lambda (deploy time only):
 │  (BaseInfra config bucket)                        │        S3 bots.yaml ─► Authentik (accounts, groups)
 └───────────────────────────────────────────────────┘
```

## Stack

One CloudFormation stack per environment, `TAK-<stackName>-AiInfra` (for example `TAK-Demo-AiInfra`). It imports the VPC, ECS cluster, KMS key, ECR repository and config bucket from BaseInfra, and the TAK Server service name from TakInfra.

| Resource | Notes |
|---|---|
| Fargate service | One task, ARM64, private subnets, no public IP. Stop before start (`minHealthyPercent` 0), circuit breaker on |
| Task definition | One container, image from the BaseInfra ECR repository (or built from `docker/ai-infra/Dockerfile` when `usePreBuiltImages` is false) |
| Security group | No ingress. Egress only on TCP 8089, 8446, 8443, 443, TCP and UDP 53 |
| Log group | `/aws/ecs/TAK-<stackName>-AiInfra-Bot` |
| Alarm | `TAK-<stackName>-AiInfra-BotsNotReady` |
| Provisioner | Optional, off when unset. Lambda-backed custom resource, see [PROVISIONING.md](PROVISIONING.md) |

## One task, one connection per bot

The bots are listed in a file in S3 that is not visible at synth time, so one ECS service per bot cannot be declared in CDK. The service is a single task with a single process. The process opens one independent TAK connection per enabled bot, each with its own certificate, own stream and own readiness state. `desiredCount` is 1 (0 stops the bots).

## Data flow

```
S3 bots.yaml ──► bot process ──► Secrets Manager (password/<account>, cert/<account>)
                    │
                    ├─► TAK Server :8446  certificate enrollment (Basic auth, service account password)
                    ├─► TAK Server :8089  CoT stream, mutual TLS with the enrolled certificate
                    ├─► TAK Server :8443  GET /Marti/api/groups/all with the client certificate (group check)
                    └─► AgentCore InvokeAgentRuntime (Region from the config)
```

1. The bot reads `ai-infra/bots.yaml` from the BaseInfra config bucket once at start.
2. For each enabled bot it reads the password secret. If the certificate secret is missing or has less than 60 days left, it enrolls on 8446 and stores the result in the certificate secret.
3. It connects to 8089 with the certificate. The server certificate is verified against the CA chain returned at enrollment.
4. It checks over 8443 that every configured group is present and active. Until then the bot is not ready: it sends and answers nothing.
5. Chat addressed to the callsign goes to the AgentCore Runtime through `InvokeAgentRuntime`. The reply goes back as chat, and a map marker the runtime queued is sent as a CoT event to the sender.

The bot reaches TAK Server through the public service name from private subnets, via the VPC NAT gateway, because no VPC-internal path exists yet ([OPEN-POINTS.md](OPEN-POINTS.md)).

## Regions

| Component | Region |
|---|---|
| Bot, S3 config, secrets, alarm | The region of the TAK stack (Demo: ap-southeast-2, Test: us-west-2) |
| Bedrock agents and knowledge bases | `bedrock.region` in `cdk.json` for IAM, and `region` per bot in the config file for calls |
| `AiInfraBedrock` stack | `bedrock.region` (Sydney), created only when `bedrockStack.enabled` is true and `bedrock.region` differs from the TAK region. See [Bedrock stack](#bedrock-stack) |

## Bedrock stack
`TAK-<stackName>-AiInfraBedrock` is a second CloudFormation stack in `bedrock.region`. It exists because Auckland has no Bedrock Agents or Knowledge Bases. It is created when `bedrockStack.enabled` is true and `bedrock.region` differs from the TAK region (`CDK_DEFAULT_REGION`). When both are the same region, `bin/cdk.ts` prints one note and creates only the bot stack, unless `bedrockStack.allowSameRegion` is true (Demo, after its Bedrock resources moved out of `tak-infra`). The stack imports nothing from the other stacks and has no `Fn::ImportValue`, because CloudFormation cannot reference another region. Values pass through outputs, which the operator copies, and which the scripts read by exact name.
Deployed and checked on Test, see [OPEN-POINTS.md](OPEN-POINTS.md).
| Resource | Notes |
|---|---|
| KMS key | Rotation on, alias `alias/TAK-<stackName>-AiInfraBedrock` |
| Documents bucket | Generated name, KMS encryption with the stack key, SSL only, public access blocked |
| Knowledge base per name in `bedrockStack.knowledgeBases` | S3 Vectors index, role, knowledge base `<name>-s3v`, data source `<name>-s3` on `bedrock-kb/<name>/` |
| GeoJSON query Lambda | Python 3.12, called by the `query_geojson` and `query_road_events` tools of the runtime (the second reads the NZTA Journeys road events feed and answers from it) |
| ArcGIS geocode Lambda and secret | Python 3.12. Secret name `tak-arcgis-credentials` unless `bedrockStack.arcgis.secretName` is set. The operator writes the value |
| CloudTAK broadcast feeds Lambda and secret | Python 3.12, 45 s, 512 MB, called by the `query_broadcast_feeds` tool ([roadmap/BROADCAST-FEEDS.md](roadmap/BROADCAST-FEEDS.md)). Secret name `tak-cloudtak-feeds` unless `bedrockStack.cloudtak.secretName` is set: JSON `{"url": ..., "feeds": {feed: {"connection": id, "token": ...}}}`, a placeholder until the operator runs `scripts/bedrock/create-cloudtak-feed-tokens.py` |
The RELAY agent is an AgentCore Runtime in the stack (`bedrockStack.agentRuntime.enabled`, off when unset), with its execution role and an arm64 image that CDK builds from `agent/` during the deploy. Bedrock Agents Classic is retired: no script creates an agent, an alias or a `BedrockAgentRole-*` role any more.
### Outputs
Exported as `TAK-<stackName>-AiInfraBedrock-<Name>`.
| Output | Goes to |
|---|---|
| `BedrockRegion` | `cdk.json` `bedrock.region` and `region` in `bots.yaml` |
| `BedrockKb<Name>Id` (`nema-cdem` gives `NemaCdem`) | Information. The runtime of the stack searches the knowledge base itself |
| `BedrockDocumentsBucketName`, `BedrockKmsKeyArn`, `BedrockGeoJsonLambdaArn`, `BedrockArcGisLambdaArn`, `BedrockKb<Name>DataSourceId` | Read by the scripts. Not copied anywhere |
| `BedrockArcGisSecretArn`, `BedrockCloudTakSecretArn` | Information for the operator who sets the secret value |
| `BedrockCloudTakLambdaArn` | Information. The runtime gets the ARN in its environment |
| `BedrockAgentRuntimeArn`, `BedrockAgentRuntimeId` | Only with `bedrockStack.agentRuntime.enabled`: the AgentCore Runtime of the RELAY agent. The ARN goes to `agentRuntimeArn` in `bots.yaml`. The id, or `<name>-*` for every runtime of that name, goes to `cdk.json` `bedrock.agentRuntimeIds` ([roadmap/AGENTCORE-MIGRATION.md](roadmap/AGENTCORE-MIGRATION.md)) |
### Layout per environment
| Environment | Bot stack | Bedrock stack |
|---|---|---|
| Test | `us-west-2` | `ap-southeast-2` |
| Prod | `ap-southeast-6` | `ap-southeast-2` |
| Demo | `ap-southeast-2` | `ap-southeast-2`, the same region. The stack exists through `bedrockStack.allowSameRegion` |
Rule: no cross-region lookup. The bot stack does not read the Bedrock stack. The ids reach it through `cdk.json` (or the `--context` overrides) and `bots.yaml`.
## IAM

Task role:

| Permission | Resource |
|---|---|
| `s3:GetObject` | The one config object |
| `secretsmanager:GetSecretValue`, `DescribeSecret` | `<prefix>/password/*` |
| `secretsmanager:GetSecretValue`, `DescribeSecret`, `CreateSecret`, `PutSecretValue`, `TagResource` | `<prefix>/cert/*` |
| `kms:Decrypt`, `GenerateDataKey`, `DescribeKey` | The BaseInfra key |
| `bedrock-agentcore:InvokeAgentRuntime` | `runtime/<id>` and `runtime/<id>/runtime-endpoint/*` for each id in `bedrock.agentRuntimeIds` |

The bot role already builds these ARNs from `bedrock.region`, so a runtime in Sydney needs no change to the role when the bot runs in another region. The bot stack tests cover a Test-style and a Prod-style layout. The bot holds no Authentik credential. With `ecs.enableEcsExec` true, CDK adds the standard ECS Exec statements. Empty Bedrock lists mean no Bedrock permissions and a synth warning.

## Secret layout

Prefix `TAK-<stackName>-AiInfra/bots`:

| Secret | Content | Written by | Read by |
|---|---|---|---|
| `<prefix>/password/<account>` | Plain password string | Provisioner (once) | Bot |
| `<prefix>/cert/<account>` | JSON `{cert, key, ca[], notAfter, enrolledAt}` | Bot | Bot |

Both are encrypted with the BaseInfra key. Separate prefixes let IAM allow "read the password" without "write the certificate".

## Metrics and alarm

The bot writes CloudWatch Embedded Metric Format lines to stdout, namespace `TAK/AiInfra`. No `PutMetricData` permission is needed.

| Metric | Dimensions | Meaning |
|---|---|---|
| `BotsNotReady` | `Environment` | Enabled bots that are not ready |
| `BotsNotReady`, `BotReady` | `Environment`, `Bot` | Per bot, 0 or 1 |

Lines are written at start, every 60 s, on each readiness change and once at shutdown. The alarm fires when `BotsNotReady` is 1 or more for 3 of 3 one-minute periods. Missing data counts as breaching when `desiredCount` is 1, so a dead task alarms. `monitoring.alarmTopicArn` adds an SNS action.

## Stack outputs

Exported as `TAK-<stackName>-AiInfra-<Name>`: `BotServiceArn`, `BotLogGroupName`, `BotSecretPrefix`, `ConfigObjectUri`, `BotConfigKeyOutput`, and `ProvisionerFunctionArn` (only when the provisioner is enabled).
