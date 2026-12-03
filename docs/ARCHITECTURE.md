# Architecture

What this repository deploys today. For the reasons behind the design see [DESIGN.md](DESIGN.md). Nothing here has been tested against a live TAK Server or Authentik; see [OPEN-POINTS.md](OPEN-POINTS.md).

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
                    └─► Bedrock InvokeAgent (Region from the config)
```

1. The bot reads `ai-infra/bots.yaml` from the BaseInfra config bucket once at start.
2. For each enabled bot it reads the password secret. If the certificate secret is missing or has less than 60 days left, it enrolls on 8446 and stores the result in the certificate secret.
3. It connects to 8089 with the certificate. The server certificate is verified against the CA chain returned at enrollment.
4. It checks over 8443 that every configured group is present and active. Until then the bot is not ready: it sends and answers nothing.
5. Chat addressed to the callsign goes to the Bedrock agent through `InvokeAgent`. The reply goes back as chat.

The bot reaches TAK Server through the public service name from private subnets, via the VPC NAT gateway, because no VPC-internal path exists yet ([OPEN-POINTS.md](OPEN-POINTS.md)).

## Regions

| Component | Region |
|---|---|
| Bot, S3 config, secrets, alarm | The region of the TAK stack (Demo: ap-southeast-2, Test: us-west-2) |
| Bedrock agents and knowledge bases | `bedrock.region` in `cdk.json` for IAM, and `region` per bot in the config file for calls |
| `AiInfraBedrock` stack in Sydney | Not part of this pass |

## IAM

Task role:

| Permission | Resource |
|---|---|
| `s3:GetObject` | The one config object |
| `secretsmanager:GetSecretValue`, `DescribeSecret` | `<prefix>/password/*` |
| `secretsmanager:GetSecretValue`, `DescribeSecret`, `CreateSecret`, `PutSecretValue`, `TagResource` | `<prefix>/cert/*` |
| `kms:Decrypt`, `GenerateDataKey`, `DescribeKey` | The BaseInfra key |
| `bedrock:InvokeAgent` | `agent-alias/<agentId>/*` for each id in `bedrock.agentIds` |
| `bedrock:Retrieve` | Each knowledge base in `bedrock.knowledgeBaseIds` |

The bot holds no Authentik credential. With `ecs.enableEcsExec` true, CDK adds the standard ECS Exec statements. Empty Bedrock lists mean no Bedrock permissions and a synth warning.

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
