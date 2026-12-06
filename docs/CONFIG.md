# Bot configuration

The bots are configured by one YAML file in S3, as the TAK-GPT plugin is. The file is read once when the service starts. To apply a change, upload the file and restart the service.

Location: `s3://<BaseInfra config bucket>/ai-infra/bots.yaml`.

The file holds no secrets. Passwords and certificates live in Secrets Manager ([ARCHITECTURE.md](ARCHITECTURE.md)).

## Top level

| Key | Type | Default | Notes |
|---|---|---|---|
| `version` | `1` | unset | Optional |
| `limits` | object | unset | Optional, see below |
| `bots` | list | required | At least one entry |

Unknown keys are rejected so a typo cannot silently disable a bot.

## `limits`

| Key | Type | Default | Notes |
|---|---|---|---|
| `perSenderPerMinute` | integer, 1 or more | off | Messages per sender per minute, per bot |
| `maxAgentCallsPerMinute` | integer, 1 or more | off | Agent calls per minute from all senders together, per bot |
| `maxAgentCallsPerDay` | integer, 1 or more | off | Agent calls per UTC day, per bot |

## `bots[]`

| Key | Type | Default | Legacy key |
|---|---|---|---|
| `botName` | string | required | `botName` |
| `callsign` | string | `botName` | new. The legacy plugin used `botName` as the callsign |
| `enabled` | boolean | off when unset | new |
| `latitude`, `longitude` | number, -90..90 and -180..180 | required | same |
| `groups` | list of strings, at least 1. `__ANON__` is rejected | required | `groups` |
| `groupName` | string | required | `groupName` |
| `role` | string | required | `role` |
| `cotType` | string | required | `cotType` |
| `region` | string | required | `region` (Bedrock Region) |
| `agentRuntimeArn` | `arn:aws:bedrock-agentcore:<region>:<account>:runtime/<id>` | required, in the region of the bot | new. The `BedrockAgentRuntimeArn` output of the Bedrock stack. A recreated runtime has a new id: change the ARN and restart the bot |
| `agentType` | `agentcore` | optional | new. Accepted for files written while Bedrock Agents Classic existed. It has no effect |
| `serviceAccount` | lower-case letters, digits and dashes, not starting with `etl-` | required | new. The Authentik account the bot signs in with |
| `passwordSecretName` | string | `<prefix>/password/<serviceAccount>` | new |
| `certSecretName` | string | `<prefix>/cert/<serviceAccount>` | new |

Secret names given explicitly must start with the environment's secret prefix (`TAK-<stackName>-AiInfra/bots/password/` or `.../cert/`), otherwise the file is rejected.

## Dropped from the legacy file

`modelType` and `modelName`. The bot talks only to the AgentCore Runtime.

Retired with Bedrock Agents Classic: `agentId`, `agentAliasId`, `knowledgeBaseId`, `knowledgeBaseIds` and `knowledgeBaseResults`. The agent, its knowledge bases and the number of passages are set in the Bedrock stack (`bedrockStack.agentRuntime`). A file that still has one of these keys is rejected with `Unexpected property` and the bot does not start, so remove them before you deploy a bot image from this change.

## Validation

```bash
cd service
npm run config:validate -- ../config/examples/demo.bots.yaml --secret-prefix TAK-Demo-AiInfra/bots
npm run config:validate -- bots.yaml --env-config ../cdk.json --profile dev-test
```

Exit code 0 is valid, 1 means violations (listed), 2 is a usage error. With `--env-config` the check also requires every agent and knowledge base id to be in the `bedrock` allow-list of that profile, because IAM only allows those.

## Upload
Run `npm ci` in `service/` once first: the script runs the validator through `npm --prefix service run`.


```bash
AWS_PROFILE=<profile> scripts/upload-config.sh Demo config/examples/demo.bots.yaml
scripts/upload-config.sh --dry-run Demo config/examples/demo.bots.yaml
```

The script validates first, reads the bucket from the BaseInfra output `S3EnvConfigArnOutput` of `TAK-<env>-BaseInfra`, copies the file to `ai-infra/bots.yaml` and prints the restart command. `--dry-run` still makes the read-only CloudFormation lookup, but never copies.

Restart to apply:

```bash
aws ecs update-service \
  --cluster TAK-<env>-BaseInfra \
  --service TAK-<env>-AiInfra-Bot \
  --force-new-deployment
```

## Seeds and running next to the plugin

`config/examples/demo.bots.yaml` and `test.bots.yaml` are converted from the legacy files of Demo and Test. The Test seed is `enabled: false`. The Demo seed is `enabled: true`, as uploaded after the provisioner created the account. Both seeds use the callsign `RELAY First Responder Bot`, the name of the plugin bot, because the plugin is removed from Demo before ai-infra is deployed there (it is already gone on Test). In an environment where a plugin bot still runs, use a different callsign (for example `RELAY-2`) until it is removed. The Demo seed uses the `live` alias of the Demo agent. Both seeds turn the limits on (6 messages per sender per minute, 30 agent calls per minute and 500 per UTC day, per bot). While the plugin bot runs, keep a different callsign here, otherwise two bots answer the same chat. At cutover, disable the plugin bot, then set the callsign to the original name and `enabled: true`.
