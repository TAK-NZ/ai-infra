# Bedrock Agents Classic → AgentCore Runtime

> **Status (2026-12-06): Classic is retired on Test and Demo.** The agent runs in an AgentCore Runtime on both, and the comparison on Test
> passed all eight criteria ("Results"). The bot, the CDK settings, the scripts and the docs no longer know Bedrock Agents Classic, and the
> Classic agents, roles and SSM parameters of Test and Demo are deleted ("Retiring Classic"). Production gets the runtime when it is
> enabled there. Tracked in TAK-NZ/ai-infra#3 (this migration), #5 (retire Classic) and
> #4 (CloudTAK tool), all part of #1.

Amazon Bedrock Agents Classic is in maintenance mode and closed to new customers since 2026-07-30. The
Test and Demo accounts can still run it. A new account (try.tak.nz) cannot, so the agent has to move to
**AgentCore Runtime**, with the **Strands Agents SDK** as the loop. SENTINEL was dropped and has no replacement.

## Decisions

| Point | Decision | Reason |
|---|---|---|
| Runtime or Harness | Runtime (our container) | Harness has no `RETURN_CONTROL` equivalent. With Runtime the loop is our code, so the map marker tool stays possible |
| Language | Python and Strands | The AgentCore SDK and Strands are Python first. The bot talks to the agent through the `AgentClient` interface, so the languages do not meet |
| Where it lives | `agent/` in this repository, deployed by the Bedrock stack (`bedrockStack.agentRuntime`) | The runtime needs the knowledge bases and the two tool Lambdas of that stack. Off when unset |
| Classic and AgentCore side by side (superseded by the retirement of Classic) | Per bot in `bots.yaml`: `agentType: classic | agentcore` (default classic), with `agentRuntimeArn` for the runtime. Both agents could stay in the file | The switch back is a config change. Classic stays until #5 |
| Map markers | The tool validates and queues the marker. The bot sends the CoT after the answer | The bot holds the TAK connection, so no round trip to a client is needed. See "Marker tool" |
| Tool code | The agent calls the existing GeoJSON and ArcGIS Lambdas with the Bedrock action group event format | One copy of the logic, and the answers do not change |
| Knowledge base | The same S3 Vectors knowledge bases, searched with `bedrock-agent-runtime:Retrieve` (8 passages) | Nothing to migrate |
| Conversation memory | In the process, per runtime session id, 30 minutes idle like Classic | One session id per sender and chat already exists. AgentCore Memory can follow if needed |
| Model | `au.anthropic.claude-sonnet-5-5`, temperature 1.0, no thinking | Same as the Classic agent. The default Classic prompts add a `thinking` field that this model rejects; the Strands model sends none |
| Region | The Bedrock region (Sydney for Auckland). The AgentCore control plane answers in `ap-southeast-2` and `us-west-2`, not in `ap-southeast-6` | |
| Image | linux/arm64, built from `agent/` by CDK (`DockerImageAsset`). A pre-built image from CI follows | AgentCore Runtime accepts arm64 containers only |

## How the pieces fit

```
bot (ECS)  --InvokeAgentRuntime {prompt}-->  AgentCore Runtime  (relay_<name>, container of agent/)
   ^                                              |  Strands agent, Claude via Converse
   |  {text, markers[], tools[]}                  |-- search_knowledge_base -> bedrock-agent-runtime Retrieve
   +----------------------------------------------|-- query_geojson -> GeoJSON Lambda
        the bot sends the markers as CoT          |-- find_place, route_between, reverse_geocode -> ArcGIS Lambda
                                                  |-- find_fire_station -> the station directory in the image (agent/data)
                                                  |-- find_place_name -> the NZ Gazetteer in the image (agent/data)
                                                  '-- create_tak_map_marker -> queued in the response
```

Contract between the bot and the runtime: the request is `{"prompt": "<text with the location prefix>"}` with the
runtime session id of the sender. The response is `{"text": "...", "markers": [{type, callsign, lat, lon, iconsetpath?}],
"tools": ["route_between", ...], "usage": {"inputTokens", "outputTokens"}, "durationMs"}`. The bot reads `text` and `markers`; the rest is
for measuring. A tool call limit of 8 per request stops a loop. Each request also writes one JSON line to the runtime log:
`{"event": "agent_request", "outcome": "ok", "session", "durationMs", "tools", "markers", "inputTokens", "outputTokens", "replyChars"}`,
never the question or the answer.

### Marker tool

Classic returns the call to the bot (`RETURN_CONTROL`); the bot validates it, sends the CoT and gives the result back
to the model, which can then correct a bad type. The runtime tool does the checks that catch the usual mistakes
(empty or malformed type, empty callsign, coordinates out of range) and returns the same `{status, report}` text, so
the model can still correct itself. It cannot know whether the bot's send succeeded, and a type name without a dash
(`hostile ground`) is mapped by the bot, not the agent. If the bot rejects a marker, it adds a line to the answer.

## Steps

1. **Agent and runtime** (`agent/`, `lib/constructs/agentcore-runtime.ts`, `bedrockStack.agentRuntime`): done on this branch.
   Python tests (tools, sessions, wiring, prompt) and CDK tests (role, environment, outputs, validation).
2. **Bot client**: `AgentCoreAgentClient` over `InvokeAgentRuntime` (`@aws-sdk/client-bedrock-agentcore`), `agentType` and
   `agentRuntimeArn` in `bots.yaml`, the allow-list `bedrock.agentRuntimeIds` in `cdk.json` (checked by the validator) and the
   IAM permission `bedrock-agentcore:InvokeAgentRuntime` on the runtime and its endpoints. Built.
   An entry `<name>-*` allows every runtime of that name, because recreating a runtime gives it a new id.
3. **Image at deploy time** (replaces "image from CI"): the image stays a CDK `DockerImageAsset`, built during the Bedrock stack deploy
   and skipped when the image of that content hash is already in the CDK asset repository. A prebuilt image in the BaseInfra
   repository does not fit: that repository is in the TAK region, the runtime is in `bedrock.region` (Sydney), and the two
   regions differ for Test and for production (AgentCore docs replicate images per region; cross-region pulls are not confirmed).
   The deploy job builds the arm64 image natively on `ubuntu-24.04-arm` (as CloudTAK and utils-infra do), because `pip` runs in the
   Dockerfile. Done in `demo-deploy.yml`. Production gets the same runner in `production-deploy.yml` when
   `bedrockStack.agentRuntime.enabled` is set for it.
4. **Comparison on Test**: deploy with `scripts/deploy-test.sh`, run `scripts/bedrock/benchmark/runtime_compare.py` (commands in its README) against the criteria below, then switch the Test bot. Done on 2026-12-06, see "Results".
5. **Demo**: `demo-deploy.yml` deploys the runtime (`agentRuntimeEnabled=true` in `BEDROCK_CONTEXT`) and the bot role gets
   `relay_Demo-*` from `bedrock.agentRuntimeIds` in the `dev-test` block of `cdk.json`, which the Demo deploy uses. Then switch the
   Demo bot in `bots.yaml` (`agentType: agentcore` and the `BedrockAgentRuntimeArn` output), restart it, and watch it for a few days.
   Built, not yet run.
6. **Retire Classic** (#5): see "Retiring Classic".

## Acceptance criteria

Fixed before the first comparison run, as for a feasibility study. A failed run is recorded and re-run with a stated
condition; the criteria are not edited afterwards. Classic is closed to new customers, so the move happens in any case. The
criteria therefore do not decide whether to migrate. They show where the runtime is worse than Classic, so that it is fixed before Demo.

Both agents get the same questions through their real interface (`InvokeAgent` on the `live` alias, `InvokeAgentRuntime`),
three runs each, in the same account, with the same knowledge base content.

| # | Criterion | Pass |
|---|---|---|
| 1 | Answer quality on the 37 knowledge base questions of `scripts/bedrock/benchmark/questions.json`, judged blind by the benchmark judge | Mean score of AgentCore at least 95% of Classic's |
| 2 | Tool choice on 12 tool questions (4 route, 3 live data, 2 place or address, 3 marker): the expected tool is called | At least 90% of the runs, and no run without a tool where one is required |
| 3 | Marker requests | Every valid marker request returns one marker with a valid type, a callsign and in-range coordinates |
| 4 | Latency over all runs, from request to the last byte | Median at most 1.3 times Classic's, 95th percentile at most 1.5 times |
| 5 | First call of a new runtime session (cold start included) against a warm call in the same session | At most 10 seconds more, in every trial (5 trials) |
| 6 | Reliability: 50 calls in a row | No error that reaches the user |
| 7 | Cost per call, from the token counts of the model calls | At most 1.5 times Classic's estimate |
| 8 | Session memory: a follow-up that depends on the previous answer | Answered correctly in 4 of 5 pairs |

## Results
Run on Test on 2026-12-06 against the runtime `relay_Demo-FoPJi1BrQX` and the Classic agent `LFJGHQCKJS` (alias `live`), both in
Sydney and with the same knowledge base. 147 calls per agent (3 runs of 49 questions). The criteria were not changed after the run.
| # | Criterion | Result | Numbers |
|---|---|---|---|
| 1 | Answer quality | pass | AgentCore 3.73 of 5, Classic 3.73: ratio 1.00 (needs 0.95) |
| 2 | Tool choice | pass | 36 of 36 runs called the expected tool for both agents, no run without a tool |
| 3 | Markers | pass | 9 of 9 marker requests returned one valid marker |
| 4 | Latency | pass | Median 5.8 s against 4.8 s (x1.21, needs at most 1.3). 95th percentile 9.4 s against 9.0 s (x1.04, needs at most 1.5) |
| 5 | Cold start | pass | The first call of a session took at most 2.0 s more than a warm call in 5 trials (median 1.4 s, needs at most 10 s) |
| 6 | Reliability | pass | 50 calls in a row (median 5.9 s, longest 10.5 s), 0 errors, 0 second attempts |
| 7 | Cost per call | pass | 26,179 against 21,481 input-token units (x1.22, needs at most 1.5; one output token counts as 5). Both counts are the model usage reported by each agent |
| 8 | Session memory | pass | 5 of 5 follow-ups used the earlier answer (needs 4) |

What the run shows beyond the criteria:
- The runtime made 2.8 tool calls per question on average, Classic 2.2. On the knowledge base questions the runtime used 23,400 input tokens per call on average, Classic 17,300.
- A marker request takes 7 to 9 s and 36,000 to 92,000 input tokens on both agents (Classic 6 to 7 tool calls, the runtime 4 to 7), because the model searches the knowledge base and
  looks the place up several times. This is in the shared system prompt, not in the runtime. A shorter path is possible work for later.
- The judge flagged 57 of 111 Classic answers and 61 of 111 runtime answers as containing a claim the passages do not support. Nine answers of each agent scored 2 or lower for correctness.
  "Overconfident" was 14 for Classic and 19 for the runtime. Both agents share this. Quality of the answers, not the runtime, is where there is room to improve.
- The slowest runtime calls were the multi-step questions (about 10 s).
- The Test bot answered two DMs through the runtime in 3.7 and 7.6 s on the first attempt.

## Earlier checks

- The agent runs end to end against the Demo account from a laptop (Strands, `au.anthropic.claude-sonnet-5-5`, the new
  knowledge base `TCWQ8PTML3`, the two Lambdas). Four questions gave the same answers as the Classic agent, using
  `search_knowledge_base`, `route_between`, `query_geojson` and `find_place` followed by `create_tak_map_marker`.
  Times were 7.2, 9.6, 3.6 and 8.8 seconds (Classic: 6.1, 9.8, 3.3 and 5.7). This is one run each, not a measurement
  against criterion 4.
- On Test (2026-12-06, first deployment of step 1): the runtime `relay_Demo-MqF77XD05K` is `READY` (version 1,
  DEFAULT endpoint `READY`, 30 minutes idle and 8 hours maximum session). `scripts/bedrock/check-runtime.py` called it
  with four questions, each in a new session, so each call included a cold start: 8.2, 12.4, 4.5 and 9.7 seconds, with the
  expected tools (`search_knowledge_base`, `route_between`, `query_geojson`, and `search_knowledge_base` ending in
  `create_tak_map_marker`, which queued one marker with a hazardous-material icon). Not a measurement against the criteria.
- The bot client against the runtime and the criteria: see "Results".

## Retiring Classic
What was removed from the repository:
- The bot: the Classic client (`InvokeAgent`, the `RETURN_CONTROL` loop), `agentId`, `agentAliasId`, `knowledgeBaseId(s)` and `knowledgeBaseResults` in `bots.yaml`, the `@aws-sdk/client-bedrock-agent-runtime` dependency. `agentType` is still accepted (only `agentcore`) so that files written before the retirement stay valid.
- CDK: `bedrock.agentIds` and `bedrock.knowledgeBaseIds` (and their contexts), the `bedrock:InvokeAgent` and `bedrock:Retrieve` statements of the bot role, and the `bedrock.amazonaws.com` resource policy of the two tool Lambdas. The runtime reaches the Lambdas with its own role.
- Scripts: `setup-bedrock-agent.py` (with the orchestration prompt template), `check-agent.py`, `runtime_compare.py` and `agent_compare.py`, and their tests. The knowledge base documents stay in `scripts/bedrock/`. `sync-bedrock-documents.sh` still copies the documents and starts the ingestion.

What the operator deleted in each account (Demo and Test) on 2026-12-06, after the new bot was deployed and answering. A read-only check afterwards found no Classic agent, no `BedrockAgentRole-*` role and no `/tak/*/bedrock/*` SSM parameter in either account:
1. The Classic agent `NEMA-CDEM-Bot` (its alias `live` first; the aliases and versions go with the agent).
2. The IAM role `BedrockAgentRole-nema-cdem-ap-southeast-2` and its inline policy `BedrockAgentPolicy`.
3. The SSM parameters `/tak/demo/bedrock/nema-cdem/{agent-id,agent-alias-id,kb-id}` in `ap-southeast-2`, which only the agent script read and wrote. Demo also has stale `/tak/demo/bedrock/nzdf/*` parameters from SENTINEL.

Test also held the legacy plugin agent in `us-west-2` (`VD0WWTPDKM`, role `BedrockAgentRole-nema-cdem`), which belonged to tak-infra and not to ai-infra. The operator deleted it the same day, after the plugin was gone from Test, and `us-west-2` has no agent left.

Checked after the deploys: both bots answer direct messages through the runtime, both runtimes answer route, volcano, address and marker questions with the tool Lambdas (which no longer have a resource policy), and no live `bots.yaml` has a retired key.

There is no way back to Classic. To undo a bad change, deploy the previous commit: the Bedrock stack with the previous `agent/` image, and the bot with the previous image tag. The runtime can be switched off with `bedrockStack.agentRuntime.enabled` unset, which leaves the bot without an agent.
## Reference

- AgentCore Runtime permissions: https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-permissions.html
- Strands Agents SDK: https://strandsagents.com
