# Runbook: Bedrock stack in Test
Test account: the TAK stacks run in `us-west-2` with `stackName=Demo` and `envType=dev-test`. The Bedrock stack runs in `ap-southeast-2`. The legacy plugin bot and its agent `VD0WWTPDKM` stay in `us-west-2` and are not touched.
Nothing in this runbook has been run against a live account. Use `<account-id>` for your account number. Do not commit secret values.
## 0. Prerequisites and bootstrap
- BaseInfra, AuthInfra and TakInfra of `stackName=Demo` are deployed in `us-west-2`.
- AWS CLI with a profile for the Test account. The shell region (profile or `AWS_REGION`) must be `us-west-2`, because the stack creation rule compares it with `bedrock.region`.
- `npm ci` in the repository root and in `service/`, Python 3 with `boto3`.
- Bootstrap the Bedrock region once:
```bash
npx cdk bootstrap aws://<account-id>/ap-southeast-2
```
## 1. Deploy the Bedrock stack
```bash
npm run build && npm run cdk deploy -- TAK-Demo-AiInfraBedrock \
  --context envType=dev-test \
  --context stackName=Demo \
  --context tak-project="TAK on AWS" \
  --context tak-component="AiInfra" \
  --context tak-region=us-west-2 \
  --context bedrockStackEnabled=true \
  --context agentRuntimeEnabled=true \
  --require-approval never
```
`agentRuntimeEnabled=true` adds the AgentCore Runtime of the RELAY agent. CDK builds its arm64 image from `agent/` during the deploy, which takes several minutes on an amd64 machine. Leaving the setting out of a later deploy removes the runtime. `scripts/deploy-test.sh bedrock` runs this command with the values from `config/examples/test.cdk-context.json` (`--dry-run` prints it, `--diff` shows what a deploy would change). The outputs are listed in [ARCHITECTURE.md](ARCHITECTURE.md#bedrock-stack).
## 2. Set the ArcGIS secret value
The values come from the operator and are never committed.
```bash
aws secretsmanager put-secret-value --region ap-southeast-2 \
  --secret-id tak-arcgis-credentials \
  --secret-string '{"clientId":"...","clientSecret":"..."}'
```
### The CloudTAK secret of the broadcast feeds tool
`query_broadcast_feeds` reads the broadcast channels of the CloudTAK of the environment with one CloudTAK connection token per feed, so a token reaches one feed and no token of a person or an administrator is in AWS. A CloudTAK system administrator makes the tokens once per environment with `scripts/bedrock/create-cloudtak-feed-tokens.py`: it finds the connection of each feed by name (and by the other names in `ALIASES` of the script: Test (PDX) calls the aircraft connection `ADS-B` and the flood forecast `Environment / Flooding`), checks that its `Broadcast - ...` channel exists (CloudTAK does not say which channel a connection writes to, so the two are linked by their names), creates a token without permissions, tries it on its connection and writes `{"url", "feeds": {feed: {"connection", "token"}}}` to the secret. Tokens are never printed, the administrator token comes from the environment.
```bash
CLOUDTAK_URL=https://map.example.com CLOUDTAK_ADMIN_TOKEN='etl.<jwt>' \
  python3 scripts/bedrock/create-cloudtak-feed-tokens.py --secret-id tak-cloudtak-feeds --region ap-southeast-2 --dry-run
CLOUDTAK_URL=https://map.example.com CLOUDTAK_ADMIN_TOKEN='etl.<jwt>' \
  python3 scripts/bedrock/create-cloudtak-feed-tokens.py --secret-id tak-cloudtak-feeds --region ap-southeast-2
```
Run it again to fill in a feed that was missing: a token that still works is kept. `--revoke-old` deletes the older `relay-feeds-*` tokens of a feed that got a new one. Until the secret is set, the tool answers that the feeds are not set up and the rest of the agent is not affected. Check it with `scripts/bedrock/check-runtime.py` and "How many aircraft are being tracked right now?".
A connection token is not read-only in CloudTAK (the routes that change a connection accept it), which is why there is one per feed and why the Lambda only ever sends GET requests.
## 3. Sync the documents
The source is the TAK Images bucket of BaseInfra in `us-west-2`. Run a dry run first.
```bash
scripts/sync-bedrock-documents.sh --dry-run Demo --kb nema-cdem --source-region us-west-2
scripts/sync-bedrock-documents.sh Demo --kb nema-cdem --source-region us-west-2
```
The script copies `bedrock-kb/nema-cdem/` to the documents bucket and starts one ingestion job per knowledge base. Add `--source-bucket <bucket>` to name the source bucket.
## 4. The agent (RELAY)
The agent is the AgentCore Runtime that step 1 created. Read its ARN and id from the outputs `BedrockAgentRuntimeArn` and `BedrockAgentRuntimeId` of `TAK-Demo-AiInfraBedrock`. Bedrock Agents Classic is retired, so there is no agent script and no alias.
```bash
aws cloudformation describe-stacks --stack-name TAK-Demo-AiInfraBedrock --region ap-southeast-2 \
  --query 'Stacks[0].Outputs[?starts_with(OutputKey, `BedrockAgentRuntime`)].[OutputKey,OutputValue]' --output text
```
## 5. Check the runtime
`check-runtime.py` asks the runtime questions and shows the answer, the tools it called, the markers it queued and the time of each call. It only sends questions:
```bash
python3 scripts/bedrock/check-runtime.py --runtime-arn <runtime arn> --region ap-southeast-2 \
  "What does the Group Controller do in CIMS?" \
  "How long does it take to drive from Wellington Railway Station to Palmerston North?" \
  "Create a hostile ground marker called Alpha at latitude -41.2865 and longitude 174.7762"
```
Add `--profile <profile>` when needed. The marker question ends in `create_tak_map_marker` with one queued marker, which the bot sends as CoT. A runtime that answers wrongly is fixed by a new deploy of `agent/`; to switch the bot off the runtime, set `enabled: false` in the bots file.
## 6. Copy the ids
In `cdk.json`, profile `dev-test`: `bedrock.region` is `ap-southeast-2` and `bedrock.agentRuntimeIds` is `relay_Demo-*`. The `-*` entry allows every runtime of that name, so a recreated runtime (it gets a new id) needs no deploy of the bot stack. Or pass it on the command line in step 7: `--context bedrockRegion=ap-southeast-2 --context 'bedrockAgentRuntimeIds=relay_Demo-*'`.
In the bots file (see [CONFIG.md](CONFIG.md)): `region: ap-southeast-2` and `agentRuntimeArn`, the `BedrockAgentRuntimeArn` output. Validate and upload:
```bash
cd service && npm run config:validate -- <file> --env-config ../config/examples/test.cdk-context.json --profile test
cd .. && scripts/upload-config.sh Demo <file>
```
`config/examples/test.cdk-context.json` holds the Test allow-list (the Sydney runtime), because `cdk.json` `dev-test` carries the Demo ids. `config/examples/test.bots.yaml` is the Test seed (disabled). Step 8 enables it.
## 7. Deploy the bot stack in us-west-2
```bash
npm run build && npm run cdk deploy -- TAK-Demo-AiInfra \
  --context envType=dev-test \
  --context stackName=Demo \
  --context tak-project="TAK on AWS" \
  --context tak-component="AiInfra" \
  --context tak-region=us-west-2 \
  --context bedrockRegion=ap-southeast-2 \
  --context 'bedrockAgentRuntimeIds=relay_Demo-*' \
  --require-approval never
```
`scripts/deploy-test.sh bot` runs this command plus the provisioner and the alarm email (`PROVISIONER_REVISION`, default 3, and `ALARM_EMAIL`, default `admin@tak.nz`, are set by environment). Leaving the runtime id or the alarm email out of a hand-typed command changes the stack: the bot role loses access to the Test runtime, and the alarm subscription is removed. The script reads the id from `test.cdk-context.json` and refuses to run unless the credentials are for the Test account (`TEST_ACCOUNT_ID`, default 453572736517). The ids are the Test Sydney agent and knowledge base. There is no pre-built bot image in the BaseInfra ECR repository of Test (the build workflows have not run), so the command does not set `usePreBuiltImages`. The `dev-test` default `false` makes CDK build the `linux/arm64` image from `docker/ai-infra/Dockerfile` during the deploy. On an x86 machine this runs under qemu and takes several minutes. The first deploy of the stack needs `ai-infra/bots.yaml` in the config bucket and the `password/<account>` secret to exist (step 6 and step 8).
## 8. Run the bot in the real groups on Test
The bot joins the groups of the seed (17 "Response - ..." and 20 "Coordination - ..." groups, 37 in all). TAKTeamManager owns them and its sweep replaces their membership every 60 minutes, so it removes the bot unless the prefix `svc-ai-` is in its ignored prefixes. On Test the sweep is on (`OWNED_GROUP_SWEEP_ENABLED=true` in the TeamManager config file in the config bucket). Do the TeamManager step below before you expect the bot to stay in the groups.
0. Add `svc-ai-` to `AUTHENTIK_SYNC_IGNORED_USERNAME_PREFIXES` in `s3://<config bucket>/tak-team-manager-config.env` and restart the TAKTeamManager and SyncWorker services (see [TAKTEAMMANAGER-REQUIREMENTS.md](follow-ups/TAKTEAMMANAGER-REQUIREMENTS.md)). If the bot has already been removed from the groups, run the provisioner again afterwards: deploy with `--context provisionerRevision=<a new value>` in step 2.
1. Enable the bot in a copy of the seed and upload it (the validator runs first):
```bash
sed 's/enabled: false/enabled: true/' config/examples/test.bots.yaml > /tmp/test-bots-enabled.yaml
cd service && npm run config:validate -- /tmp/test-bots-enabled.yaml --env-config ../config/examples/test.cdk-context.json --profile test && cd ..
scripts/upload-config.sh Demo /tmp/test-bots-enabled.yaml
```
2. Deploy the bot stack with the provisioner. It reads the scoped token of AuthInfra's blueprint `tak-aiinfra-setup.yaml` (export `AuthentikAiInfraTokenArn`). For an AuthInfra without it, add `--context provisionerAuthentikTokenSecretArn=<token secret arn>`; the admin token (`AuthentikAdminTokenArn`) works as a fallback. The provisioner creates `svc-ai-relay`, the secret `TAK-Demo-AiInfra/bots/password/svc-ai-relay` and the memberships. The service starts after it:
```bash
export AWS_REGION=us-west-2
npm run build && npm run cdk deploy -- TAK-Demo-AiInfra \
  --context envType=dev-test --context stackName=Demo \
  --context tak-project="TAK on AWS" --context tak-component="AiInfra" \
  --context tak-region=us-west-2 --context bedrockRegion=ap-southeast-2 \
  --context 'bedrockAgentRuntimeIds=relay_Demo-*' \
  --context provisionerEnabled=true \
  --require-approval never
```
3. Read the provisioner log for the summary. A group that does not exist as `tak_<name>` is counted as missing; the other groups are still joined.
4. Wait about 4 minutes for TAK Server to see the memberships, then message `RELAY First Responder Bot` from a user in one of the groups. The plugin bot is gone on Test, so the seed uses the plugin's name as the callsign. In an environment where a plugin bot still runs, use a different callsign (for example `RELAY-2`). Watch `/aws/ecs/TAK-Demo-AiInfra-Bot` and the alarm `BotsNotReady`.
5. To stop it: set `enabled: false`, upload and restart (the command `upload-config.sh` prints).
## Prod
The same commands with `envType=prod`, `tak-region=ap-southeast-6` and the prod `stackName`. Deploy the Bedrock stack first; the production tag workflow does this too and bootstraps the region. The first tag creates the stack with an empty runtime list and no runtime. Enable the runtime (`bedrockStack.agentRuntime.enabled`), do steps 2 to 6 afterwards, put `relay_<stackName>-*` in `cdk.json` and the runtime ARN in `bots.yaml`, then deploy again. Prod has one knowledge base, `nema-cdem`, and one agent (RELAY). SENTINEL is dropped.
## Demo
Demo moved on 2026-12-05: the workflow deploys the Bedrock stack, and the knowledge base and Lambdas were switched by recreate and re-sync ([roadmap/DEMO-BEDROCK-MIGRATION.md](roadmap/DEMO-BEDROCK-MIGRATION.md)). The retain-and-import idea that the design started from needed:
1. Set retain on the `tak-infra` resources and deploy.
2. Remove the constructs from `tak-infra`.
3. Import the retained resources into the Bedrock stack with `cdk import` or a CloudFormation import change set.
4. Keep the secret name `tak-arcgis-credentials` through `bedrockStack.arcgis.secretName`.
5. The documents bucket and the ids change, so `cdk.json` and `bots.yaml` need new ids, or the knowledge bases are re-synced.
6. `bedrockStack.allowSameRegion` allows the Bedrock stack in the same region as the TAK stack (done). `bedrockStack.knowledgeBaseNameSuffix` avoids a clash with the knowledge base name in `tak-infra` (done).
It was not used. The plan and the log of the move are in [roadmap/DEMO-BEDROCK-MIGRATION.md](roadmap/DEMO-BEDROCK-MIGRATION.md).
