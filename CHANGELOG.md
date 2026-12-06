# CHANGELOG

## Emoji Cheatsheet
- :pencil2: doc updates
- :bug: when fixing a bug
- :rocket: when making general improvements
- :white_check_mark: when adding tests
- :arrow_up: when upgrading dependencies
- :tada: when adding new features

## Version History

### Pending Release
- :pencil2: Remove `DEMO_TEST_DURATION`, which no longer exists, from `docs/AWS_GITHUB_SETUP.md`, and reword the notes on the change-set check, the override and the emergency path in section 5 and the changelog entries for the Demo Deployment change

### v1.0.1 - 2026-12-06
#### Cheaper marker requests, measured prompt changes
- :rocket: `agent/system_prompt.txt`: a marker request now needs 1.3 to 1.4 knowledge base searches instead of 3.7 to 4.0, and 26,800 to 27,600 input tokens instead of about 64,500 (-57 % to -58 %). The model asks `find_place` and the icon search in one step. The icon query is "`<thing>` icon": the old examples ("NZEM airport iconsetpath") put the right icon in the top 8 results for 5 of 10 icons, the new pattern for 8 of 10, which is why the old flow searched again and again. `find_place` gets ", New Zealand" (the first result for "Wellington Railway Station" was in Shropshire). Icons are as specific as before
- :rocket: `agent/system_prompt.txt`: grounding rules. The agent answers only from the passages and tool results, quotes codes, icon file names, section numbers and names as they appear, and when the passages do not answer says so in one line without naming an organisation or web address that is not in a passage. The list of "authoritative sources" (which named documents the knowledge base does not hold) and "consult [source]" are gone. Mean groundedness is 4.69 to 4.70 against 4.51, correctness 4.74 to 4.75 against 4.64, completeness equal (4.53 to 4.56 against 4.55)
- :tada: `scripts/bedrock/benchmark/prompt_eval.py` runs the real agent code on a developer machine with any prompt file, against the knowledge base and tool Lambdas of a Bedrock stack, records the passages each run retrieved and judges the answers against them (the judge, rubric and answer keys of `benchmark.py`). `report` checks the criteria of `docs/roadmap/AGENT-PROMPT-TUNING.md`. Nothing is deployed
- :pencil2: `docs/roadmap/AGENT-PROMPT-TUNING.md` records the criteria (fixed before the first measurement), four rounds with a three-run baseline and the decision. **The earlier figure that 55 % of the answers contain unsupported claims was wrong**: that judging saw ten shared passages, not the passages the agent retrieved. With the evidence the agent saw the unchanged prompt is flagged on 4 to 7 % of the answers and the new prompt on 5 to 6 %, so the flag rate did not improve (criterion 3 failed twice and is recorded as failed). The flags that remain are on a few questions in every variant (for example the Invercargill station entry that is not among the 8 passages retrieved)
- :white_check_mark: 14 Python tests for the pure functions of `prompt_eval.py`: valid markers, the numbers of a label, the questions the knowledge base does not hold and every criterion passing and failing
- :rocket: `package.json` and `service/package.json` are 1.0.1, so the bot image tag is `bot-1.0.1-r3` and the Demo bot restarts once. The bot code is unchanged
- :rocket: Replace the Demo Testing Pipeline with a plain Demo Deployment. Demo stays on the `dev-test` profile and is no longer switched to the prod profile and back on every push to main. Removes the revert step, the `DEMO_TEST_DURATION` wait, the Bedrock allow-list overrides of the prod window and the placeholder test. One `BEDROCK_CONTEXT` and one `BOT_CONTEXT` feed every synth and deploy
- :rocket: Rebuild the change-set validation. `validate-changeset.sh` now takes the template that `cdk synth` wrote, blocks any resource delete (change action `Remove`), and ignores removals of `AWS::Lambda::Version`. It checks the Bedrock stack and the bot stack in both Demo and Production Deployment
- :tada: Add `.github/accepted-deletes.txt`. A delete passes only when its logical ID is listed there, through a reviewed pull request
- :rocket: Remove the `[force-deploy]` commit message override and the `force_deploy` dispatch input. The deploy workflows no longer read the commit message
- :rocket: Remove `scripts/github/check-breaking-changes.sh`, its step in `cdk-test.yml` and its `stack-diff.txt` entry in `.gitignore`. The change-set check replaces it
- :rocket: Stop running the CDK tests and the Demo and Production image builds on every push or tag as their own workflows. They still run on pull requests and inside the deployment workflows
- :pencil2: Update `docs/AWS_GITHUB_SETUP.md` sections 5, 6, 7.3, 9 and 10, and the AgentCore migration note

### v1.0.0 - 2026-12-06
#### Version 1.0.0
- :tada: The current state is version 1.0.0: the standalone TAK-GPT bot service and the Bedrock stack, with the RELAY agent as an AgentCore Runtime (Strands) and Bedrock Agents Classic retired. Running on Test and Demo. Production has no runtime yet
- :rocket: `package.json` and `service/package.json` are 1.0.0, so the bot image tag is `bot-1.0.0-r<imageRevision>` (`dev-test` revision 3, `prod` revision 1). The next Demo build publishes `bot-1.0.0-r3` and the bot restarts once
- :pencil2: The changelog has no `Pending Release` section. A change adds its entry under the next version heading
#### Classic retired on Test and Demo
- :pencil2: `docs/roadmap/AGENTCORE-MIGRATION.md` records that the Classic agents, the `BedrockAgentRole-nema-cdem-ap-southeast-2` roles and the `/tak/demo/bedrock/*` SSM parameters of Test and Demo are deleted (2026-12-06), and what was checked afterwards
#### Fail the build when the bot image revision was not raised
- :rocket: `scripts/github/check-image-revision.sh` runs in `demo-build.yml` and `production-build.yml` before the build. When the image tag `bot-<version>-r<imageRevision>` exists in ECR and `service/` or `docker/ai-infra/` changed after the image was pushed, the build fails and names `context.<profile>.bot.imageRevision` in `cdk.json`. Before, the build skipped the existing tag and the old image was deployed: Demo ran an image from before the AgentCore client and rejected the new `bots.yaml` in a loop. A missing tag passes, and any other AWS error stops the check
- :rocket: The build jobs check out with `fetch-depth: 0`, because the check reads the history of `service/`
- :white_check_mark: 9 Python tests for the script (a temporary git repository with fixed commit dates and a fake `aws`): newer and older images, the Dockerfile, changes outside the image, a missing image, an AWS error, a shallow clone, the profile in the message and the arguments
- :pencil2: `docs/DOCKER_IMAGE_STRATEGY.md` states the rule: raise `bot.imageRevision` in every change to the bot that Demo or production should run
#### Retire Bedrock Agents Classic
- :tada: The bot calls only the AgentCore Runtime. `BedrockClassicAgentClient` (`InvokeAgent`, the `RETURN_CONTROL` loop) and the `@aws-sdk/client-bedrock-agent-runtime` dependency are removed. `bots.yaml` needs `agentRuntimeArn`. `agentId`, `agentAliasId`, `knowledgeBaseId`, `knowledgeBaseIds` and `knowledgeBaseResults` are no longer keys: a file that has one is rejected with `Unexpected property` and the bot does not start. `agentType` is still accepted (only `agentcore`) and has no effect, so files written before this change stay valid. **Remove the retired keys from the `bots.yaml` of each environment before you deploy this bot image.** The seeds in `config/examples/` are updated
- :rocket: `bedrock.agentIds`, `bedrock.knowledgeBaseIds` and their contexts `bedrockAgentIds` and `bedrockKnowledgeBaseIds` are removed. The bot role has `bedrock-agentcore:InvokeAgentRuntime` only, with no `bedrock:InvokeAgent` and no `bedrock:Retrieve`. `bedrock.agentRuntimeIds` is the one allow-list (a warning when it is empty). `scripts/deploy-test.sh` and `demo-deploy.yml` no longer pass the removed contexts, and `deploy-test.sh` needs `bedrock.agentRuntimeIds` in `test.cdk-context.json`
- :rocket: The two tool Lambdas lose the `bedrock.amazonaws.com` resource policy that Classic action groups needed. The runtime invokes them with the permission of its own role. Their descriptions say "RELAY agent tool"
- :rocket: `bot.imageRevision` of `dev-test` is 3, so the build publishes the bot without the Classic client for Demo
- :bug: The scripts that only served Classic are removed: `setup-bedrock-agent.py` (and `orchestration-prompt-template.txt`), `check-agent.py`, `runtime_compare.py` and `agent_compare.py`, with their tests. `check-runtime.py` and `sync-bedrock-documents.sh` replace what is still needed. The comparison results stay in `docs/roadmap/AGENTCORE-MIGRATION.md`. `benchmark.py` reads `agent/system_prompt.txt` instead of the instruction of a Classic agent
- :pencil2: The docs describe the runtime only (architecture, config, parameters, bot behaviour, quick reference, the Test runbook and the scripts README). The roadmap has a "Retiring Classic" section with what the operator deletes in each account. The benchmark page and the Demo migration log get a "historical record" note
- :white_check_mark: Tests follow: the config schema (retired keys rejected by name), the allow-list, the bot role (runtime statement only), the Lambda constructs, `deploy-test.sh` and `benchmark.py`
#### Demo runs the current bot image
- :bug: `bot.imageRevision` of the `dev-test` profile is 2, so the build workflow publishes `bot-0.1.0-r2` and Demo runs the current bot. Demo was still on `bot-0.1.0-r1`, from before the AgentCore client, because the build skips a tag that exists and the revision was not raised. That bot rejected a `bots.yaml` with `agentType` and `agentRuntimeArn` ("Unexpected property") and restarted in a loop. Raise `bot.imageRevision` when the bot service changes and Demo or production should run it. Test builds from source and was not affected
#### Demo deploys the AgentCore Runtime
- :rocket: `demo-deploy.yml` adds the AgentCore Runtime of the RELAY agent to the Demo Bedrock stack (`agentRuntimeEnabled=true` in `BEDROCK_CONTEXT`). The bot keeps using Classic until the Demo `bots.yaml` has `agentType: agentcore`, so nothing changes for users at the first deploy
- :bug: The `deploy-and-test` job runs on `ubuntu-24.04-arm`, as the build jobs of CloudTAK and utils-infra do. CDK builds the arm64 image of `agent/` in the Bedrock deploy, and the Dockerfile runs `pip`, so a native arm runner builds it without emulation
- :rocket: `bedrock.agentRuntimeIds` in the `dev-test` block of `cdk.json` is `relay_Demo-*`. The Demo workflow passes it to the bot stack, and the revert step keeps it, so the bot role does not lose the runtime permission during the test window
- :pencil2: The roadmap replaces step 3 (image from CI) with the deploy-time build. A prebuilt image in the BaseInfra repository is in the TAK region, and the runtime is in the Bedrock region, which differs for Test and production
#### Results of the AgentCore comparison on Test
- :pencil2: `docs/roadmap/AGENTCORE-MIGRATION.md` records the first comparison of the AgentCore Runtime with Classic on Test (2026-12-06). All eight criteria pass: quality ratio 1.00, tool choice 36 of 36, markers 9 of 9, median latency x1.21 and p95 x1.04, cold start at most 2.0 s more than warm, 50 calls without an error, cost x1.22, memory 5 of 5. The page also lists what the run showed beyond the criteria (marker requests use many tool calls on both agents, answer quality is the same and has room to improve)
- :pencil2: The criteria text says that they do not decide whether to migrate, because Classic is closed to new customers. The criteria themselves are unchanged
#### Allow every runtime of a name
- :rocket: `bedrock.agentRuntimeIds` accepts an entry ending in `-*` (for example `relay_Demo-*`). A runtime that is recreated gets a new id, and a fixed id then left the bot role without access until the next bot deploy. The wildcard applies to the CDK validation, the bot role (`runtime/relay_Demo-*` and its endpoints) and the allow-list check in the validator. `config/examples/test.cdk-context.json` uses it for Test
- :rocket: `scripts/deploy-test.sh` prints a warning when the checkout is behind `origin/main`. A deploy from a stale checkout had removed the Test runtime, because the old script did not pass `agentRuntimeEnabled=true`. The warning does not stop the deploy
- :white_check_mark: Tests for `runtimeIdAllowed`, the wildcard role statement and the rejected id forms
#### Comparison runner for the AgentCore migration
- :tada: `scripts/bedrock/benchmark/runtime_compare.py` runs the Classic agent and the AgentCore Runtime agent through their real interfaces and evaluates the eight acceptance criteria of the roadmap doc: blind quality scores on the 37 knowledge base questions, tool choice and markers on 12 tool questions, latency, cold start, a 50-call soak, cost from token counts and 5 follow-up pairs. `runtime_questions.json` holds the questions, written before the first run. Raw results stay out of git
- :bug: `scripts/deploy-test.sh bedrock` now passes `agentRuntimeEnabled=true` for Test (from `bedrockStack.agentRuntime.enabled` in `config/examples/test.cdk-context.json`). Without it a Bedrock stack deploy would have removed the runtime
- :white_check_mark: 16 Python tests for the runner: Classic event parsing, the marker call loop, the two attempts, the marker checks and every criterion passing and failing
#### Log every agent call
- :rocket: The bot logs `Agent replied` for every successful agent call (`agentType`, `attempt`, `durationMs`, `replyChars`) and adds `agentType` and `durationMs` to `Agent call failed`. The runtime writes one `agent_request` JSON line per request: session, outcome, duration, tools, marker count, tokens and reply length, without the question or the answer. The runtime response gains `usage` and `durationMs`, which the bot ignores
- :bug: 13 log calls passed their error text in a field called `message`, which replaced the log message (the line read `read ECONNRESET` instead of `TAK connection error`). The field is now `error`, and the logger puts `time`, `level` and `message` last so a field cannot replace them again
- :white_check_mark: Tests for the bot's call log, the logger, the token difference per request and the runtime's log line
#### AgentCore Runtime bot client (step 2 of #3)
- :tada: `AgentCoreAgentClient` calls the runtime with `InvokeAgentRuntime` and sends the markers the runtime queued, to the requester only. A marker the bot cannot send adds a line to the reply. Same 60 second call limit as the Classic client
- :tada: `bots.yaml`: `agentType` (`classic` or `agentcore`, default `classic`) and `agentRuntimeArn`. `agentId` and `agentAliasId` are now needed only for `classic`; existing files stay valid. The validator rejects a missing key for the chosen type and a runtime in another region than the bot
- :tada: `bedrock.agentRuntimeIds` (context `bedrockAgentRuntimeIds`) is the allow-list of runtimes. The bot role gets `bedrock-agentcore:InvokeAgentRuntime` on those runtimes and their endpoints, and `config:validate` checks an `agentcore` bot against the list. Empty by default, so no deploy changes
- :rocket: `scripts/bedrock/check-runtime.py` asks the runtime questions, with timings, a new session for each call or one shared session. `scripts/deploy-test.sh bot` passes the Test runtime id from `config/examples/test.cdk-context.json`, which adds the permission to the Test bot role
- :white_check_mark: 17 service tests (client, session ids, config and allow-list) and CDK tests for the bot role permission, validation and the override
#### AgentCore Runtime agent (step 1 of #3)
- :tada: `agent/`: the RELAY agent as a Strands agent for AgentCore Runtime (Python, `BedrockAgentCoreApp`, arm64 image). It has the same tools as the Classic agent (knowledge base search, GeoJSON, place, route, address, map marker) with the Lambdas and the knowledge base of the Bedrock stack, per-session history with a 30 minute idle limit, and a limit of 8 tool calls per request
- :tada: `bedrockStack.agentRuntime` (`enabled`, `modelId`, `knowledgeBaseResults`; contexts `agentRuntimeEnabled`, `agentRuntimeModelId`, `agentRuntimeKnowledgeBaseResults`) adds the runtime, its execution role and the outputs `BedrockAgentRuntimeArn` and `BedrockAgentRuntimeId` to the Bedrock stack. Off when unset, so no deploy changes. The image is built from `agent/` by CDK
- :rocket: The system prompt moved from `scripts/bedrock/nz_rag_responder.txt` to `agent/system_prompt.txt`, the one file both the Classic script and the agent read
- :white_check_mark: 24 Python tests for the agent (tools, Lambda event format, knowledge base search, marker checks, sessions, wiring) and CDK tests for the runtime, its role, validation and overrides
- :pencil2: docs/roadmap/AGENTCORE-MIGRATION.md is rewritten: decisions, contract, steps and the acceptance criteria that are fixed before the first comparison
#### Docs: group activation, single instance and reachability results
- :pencil2: docs/DESIGN.md open items 1, 2, 4 and 6 and docs/OPEN-POINTS.md record what the Test logs of 2026-12-04 and a read-only look at Demo's Authentik showed: groups added after the first login arrive active, the recheck sees a removal, the bot always enrolls with `version=3`, deploys do not overlap two sessions, and everyone on Demo shares a group with the bot
#### Docs: Demo's Bedrock resources moved
- :pencil2: README, the deployment guide, open points, architecture, design, the AWS setup guide, the Test runbook and docs/roadmap/DEMO-BEDROCK-MIGRATION.md say that Demo's Bedrock resources moved to `TAK-Demo-AiInfraBedrock` on 2026-12-05 and that `tak-infra` removed its copies (TAK-NZ/tak-infra#251). The note in `setup-bedrock-agent.py` about the `tak-infra` knowledge base name is in the past tense
#### Move Demo to the knowledge base of the Bedrock stack
- :rocket: Demo's agent `DVZVXNLGEU` now uses knowledge base `TCWQ8PTML3` of `TAK-Demo-AiInfraBedrock` and its Lambdas (alias `live` version 12). `cdk.json` `dev-test.bedrock.knowledgeBaseIds`, the Demo seed and the tests that pin the id follow. Retrieval on the old and the new knowledge base gave the same results for three queries. Rollback: alias `live` back to version 11 and the old id in `bots.yaml`
#### Deploy the Bedrock stack from the Demo workflow
- :rocket: `demo-deploy.yml` deploys `TAK-<name>-AiInfraBedrock` (dev-test profile in every phase, `bedrockStackAllowSameRegion`, knowledge base suffix `demo`, secret `tak-arcgis-credentials-ai`) before the bot stack, and checks its change set. The stack is empty and unused until the manual cutover of the agent
- :rocket: `scripts/github/validate-changeset.sh` takes `ENV_TYPE` and `EXTRA_CONTEXT` and accepts the Bedrock stack name
- :white_check_mark: CI synthesizes the Demo layout (both stacks in `ap-southeast-2`)
#### Deploy Test with one script
- :tada: `scripts/deploy-test.sh [--dry-run | --diff] bot|bedrock|all` deploys the Test stacks (`--diff` shows the change without deploying) with the stack name, agent and knowledge base ids from `config/examples/test.cdk-context.json`, the provisioner and the alarm email. It refuses to run unless the credentials are for the Test account. A hand-typed command that leaves out the ids or the alarm email changes the bot role or removes the alarm subscription
- :white_check_mark: Python tests for the printed commands, the environment overrides, the target check and the account guard
#### Allow the Bedrock stack in the TAK region
- :tada: `bedrockStack.allowSameRegion` (context `bedrockStackAllowSameRegion`) creates `TAK-<stackName>-AiInfraBedrock` although `bedrock.region` is the TAK region. Off when unset, so no existing deploy changes
- :tada: `bedrockStack.knowledgeBaseNameSuffix` (context `bedrockKnowledgeBaseNameSuffix`, an empty value counts as unset) names the knowledge base `<name>-s3v-<suffix>`, for an account where `tak-infra` still has `<name>-s3v`
- :rocket: `setup-bedrock-agent.py` also detaches an attached knowledge base named `<name>-s3v` when it attaches the new one, so the agent of Demo can be moved from the `tak-infra` knowledge base
- :white_check_mark: Tests for the plan, the context overrides, the suffix (applied and rejected) and the script swap
- :pencil2: Update docs/PARAMETERS.md, OPEN-POINTS.md, ARCHITECTURE.md, the runbook and docs/roadmap/DEMO-BEDROCK-MIGRATION.md
#### Plan the move of Demo's Bedrock resources
- :pencil2: docs/roadmap/DEMO-BEDROCK-MIGRATION.md: plan for moving Demo's Bedrock resources out of `tak-infra`, comparing retain-and-import with recreate-and-re-sync, and recommending the second

#### Add the Bedrock stack
- :tada: `TAK-<stackName>-AiInfraBedrock` stack in `bedrock.region`: KMS key, documents bucket, one S3 Vectors knowledge base per configured name, the GeoJSON and ArcGIS action Lambdas and the ArcGIS secret. It is created only when `bedrockStack.enabled` is set and the region differs from the TAK region
- :tada: Config keys `bedrockStack.*` in `cdk.json` and the context overrides `bedrockStackEnabled`, `bedrockKnowledgeBases`, `bedrockStackRemovalPolicy`, `bedrockDocumentsVersioned`, `bedrockDocumentsAutoDelete` and `bedrockArcgisSecretName`
- :tada: Agent setup script `scripts/bedrock/setup-bedrock-agent.py` with its prompt files, and `scripts/sync-bedrock-documents.sh` for the documents and ingestion jobs
- :white_check_mark: Tests for the stack, the knowledge base construct, the Lambdas (Python), the agent script and the sync script, and bot role tests for a Test-style and a Prod-style layout
- :rocket: CI runs the Python tests, shellcheck and the Test and Prod layout synths. The production deploy bootstraps the Bedrock region and deploys the Bedrock stack before the bot stack. Workflows and `scripts/github/*.sh` name the bot stack explicitly
- :pencil2: Documents for the stack, outputs, parameters and open points, and a Test runbook (`docs/RUNBOOK-TEST-BEDROCK.md`)
- :pencil2: Not tested against a live account; see `docs/OPEN-POINTS.md`

#### Add the bot service
- :rocket: The alarm email comes from the repository variables `DEMO_ALARM_EMAIL` and `PROD_ALARM_EMAIL` in the deploy workflows (`--context alarmEmail`, also in the change set check); an empty `alarmEmail` counts as unset
- :rocket: The Demo seed uses the callsign `RELAY First Responder Bot` (the plugin is removed from Demo before ai-infra is deployed there) and the `live` alias `HIZOON0T3O` of the Demo agent, not the draft alias; it is uploaded to the Demo config bucket, disabled
- :bug: The agent client times a call out with a timer it clears, not `AbortSignal.timeout()`: on Node 22 (the CI version) that signal does not keep the event loop alive, so six tests of the client were cancelled. All 159 service tests pass on Node 22 and 24
- :lock: The provisioner uses the scoped Authentik token of AuthInfra (export `AuthentikAiInfraTokenArn`, blueprint `tak-aiinfra-setup.yaml` on the auth-infra branch `feat/aiinfra-scoped-token`) by default; the admin token stays a fallback override. The docs record that group membership cannot be limited to a list of groups and that adding to a superuser group needs a permission the role lacks
- :pencil2: Move the model benchmark harness (`scripts/bedrock/benchmark/`, committed summaries only) and `docs/TAK_GPT_MODEL_BENCHMARK.md` here from tak-infra, with the plugin-era wording updated; the setup script comment that pointed at the document now resolves
- :tada: New limit `limits.maxAgentCallsPerMinute` (per bot, all senders together, off when unset) with the reply `This bot is busy. Please try again in a minute.`; the seeds set 30. It bounds a burst and the calls in flight, also when a sender changes its sender id to avoid the per-sender limit
- :rocket: The Test seed uses the callsign `RELAY First Responder Bot`, the name of the plugin bot that was removed on Test; the Demo seed keeps `RELAY-2` until its plugin is gone
- :tada: The BotsNotReady alarm notifies an SNS topic that the stack creates (`TAK-<n>-AiInfra-Alarms`, TLS enforced, CloudWatch may publish) on alarm and on recovery; `monitoring.alarmEmail` (context `alarmEmail`) subscribes an address, `monitoring.alarmTopicArn` uses an existing topic instead; the topic is exported as `BotAlarmTopicArn`
- :rocket: The Demo and Test seeds turn the limits on: 6 messages per sender per minute and 500 agent calls per UTC day, per bot
- :rocket: Drop the SENTINEL bot: removed from the Demo seed, its agent and knowledge base from the Demo allow-list, the `nzdf` knowledge base from the Prod Bedrock stack, and its prompt file
- :pencil2: Restructure the documentation like the sibling repositories: README with Quick Start, resources, environments, workflow and security sections; new Quick Reference, AWS & GitHub Setup and Docker Image Strategy guides; Configuration, Deployment and Architecture guides in the sibling layout
- :pencil2: Record what was verified on Test and what is still open in `docs/OPEN-POINTS.md`; the status lines no longer say that nothing ran against a live environment
- :pencil2: Document that TAK Server delivers a CloudTAK DM without the `marti` destination and how the bot recognises a DM
- :bug: The bot recognises a direct message from the chat room id, the event uid or the second chat group member when TAK Server has removed the `marti` destination (the bot received a CloudTAK message on Test and ignored it); the ignore log lines now list the elements and fields it saw
- :pencil2: Document that TAKTeamManager's sweep removes the bot from its owned groups on Test, and that adding the prefix `svc-ai-` to its ignored username prefixes keeps it (all group families, no pins needed)
- :bug: The bot answers direct messages that CloudTAK addresses by `dest uid` (it only accepted `dest callsign`, so CloudTAK messages were ignored); a group chat that lists the bot as a member is still ignored
- :bug: Delivered and read receipts carry `<marti><dest uid>` so TAK Server routes them to the sender
- :rocket: The bot logs at debug level why it ignored a chat (not addressed to it, or no text)
- :bug: The provisioner Lambda no longer treats the Lambda context argument as its dependencies (the first Test deploy failed with `Cannot read properties of undefined (reading 'CONFIG_BUCKET')`); the entry point builds its own dependencies and a test calls it the way the runtime does
- :bug: The bot service starts only after the provisioner has run, so the account and password secret exist when the task starts
- :pencil2: Test runs RELAY-2 in the real Response and Coordination groups with the provisioner on, using the existing AuthInfra admin token for the deploy-time provisioner; the scoped token is the Prod hardening step. `AuthentikUrl` is documented as existing
- :rocket: Test seed config and allow-list now point at the Sydney agent (`LFJGHQCKJS`, live alias `RBQPV4MOM7`) and knowledge base (`YODVLOMG5K`)
- :tada: Add `scripts/bedrock/check-agent.py` to question an agent alias and show its tools, knowledge base lookups and returned-control calls, because the AWS CLI has no `invoke-agent` command; the runbook and the script README use it
- :rocket: Add the `clean` script (removes compiled output next to the sources and the contents of `cdk.out`), so the sibling repos' chain `npm audit && npm ci && npm install && npm run clean && npm run build && npm run test:coverage` works
- :tada: Scaffold the CDK app in the `media-infra` shape: context profiles `dev-test` (Demo) and `prod`, context overrides, validation, standard tags, and CloudFormation imports from BaseInfra, TakInfra and AuthInfra. The stack imports the VPC, ECS cluster, KMS key and config bucket from BaseInfra.
- :white_check_mark: Unit tests for imports, context overrides, tags, stack config and configuration validation
- :tada: Bot service stack: one ARM64 Fargate task (stop before start, circuit breaker, private subnets, no public IP) with a task role scoped to the config object, the bot password and certificate secrets, the BaseInfra key and the configured Bedrock agents and knowledge bases; a security group without ingress; a `BotsNotReady` alarm with an optional SNS action (`monitoring.alarmTopicArn`)
- :tada: Optional Authentik provisioner (`provisioner.enabled`, off when unset): a Lambda-backed custom resource that creates the bot service accounts, stores each password once in Secrets Manager and adds the accounts to their groups. It only adds, refuses accounts it did not create, and does nothing on delete
- :tada: GitHub workflows for tests, image build and deploy, adapted from `media-infra`
- :white_check_mark: Tests for the provisioner against a fake Authentik API and for the synthesized stack in Demo and Test style
- :tada: Bot config format in S3 (`ai-infra/bots.yaml`, legacy keys kept), seeds for Demo and Test converted from the legacy files, a validator (`config:validate`) and `scripts/upload-config.sh`
- :white_check_mark: Tests for the config schema, TAK client, bot runtime and agent client against fakes
- :pencil2: Architecture, bot, configuration, parameters, deployment, provisioning and open-point documents, and requirement documents for auth-infra, TAKTeamManager and tak-infra
- :pencil2: Not tested against a live TAK Server or Authentik; see `docs/OPEN-POINTS.md`
- :bug: The provisioner response to CloudFormation carries counts per bot, not group names, and drops to totals when it grows, so many bots or groups cannot exceed the 4096 byte limit
- :bug: The bot discards an issued certificate that cannot be read instead of reusing it on every retry
- :pencil2: Document the fixed ECS service name, the unverified Authentik group name decision, and the group lookup name in the auth-infra requirements
#### Set the npm audit policy
- :pencil2: Add `.npmrc` with `audit-level=critical`, as in tak-infra, auth-infra and utils-infra, so `npm audit` exits 0 for the two low findings about the minimatch copy bundled in aws-cdk-lib 2.278.0. The note in the file says why they cannot be fixed yet and when to re-check
