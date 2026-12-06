# Bedrock Agents Classic → AgentCore Runtime

> **Status (2026-12-06): in progress.** Step 1 (the agent and the runtime in the Bedrock stack) is deployed on Test
> and answers. Step 2 (the bot client) is built, not deployed. Demo has no runtime. Work is tracked in TAK-NZ/ai-infra#3 (this migration),
> #5 (retire Classic) and #4 (CloudTAK tool), all part of #1.

Amazon Bedrock Agents Classic is in maintenance mode and closed to new customers since 2026-07-30. The
Test and Demo accounts can still run it. A new account (try.tak.nz) cannot, so the agent has to move to
**AgentCore Runtime**, with the **Strands Agents SDK** as the loop. SENTINEL was dropped and has no replacement.

## Decisions

| Point | Decision | Reason |
|---|---|---|
| Runtime or Harness | Runtime (our container) | Harness has no `RETURN_CONTROL` equivalent. With Runtime the loop is our code, so the map marker tool stays possible |
| Language | Python and Strands | The AgentCore SDK and Strands are Python first. The bot talks to the agent through the `AgentClient` interface, so the languages do not meet |
| Where it lives | `agent/` in this repository, deployed by the Bedrock stack (`bedrockStack.agentRuntime`) | The runtime needs the knowledge bases and the two tool Lambdas of that stack. Off when unset |
| Classic and AgentCore side by side | Per bot in `bots.yaml`: `agentType: classic | agentcore` (default classic), with `agentRuntimeArn` for the runtime. Both agents can stay in the file | The switch back is a config change. Classic stays until #5 |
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
3. **Image from CI**: build and push the agent image in the build workflows, as for the bot; `usePreBuiltImages` for the runtime.
4. **Comparison on Test**: deploy with `scripts/deploy-test.sh`, run `scripts/bedrock/benchmark/runtime_compare.py` (commands in its README) against the criteria below, then switch the Test bot. The runner and its questions are built; the first full run needs the runtime and the bot with the call logging deployed.
5. **Demo**: the same through the Demo workflow, switch the bot, watch it for a few days.
6. **Retire Classic** (#5): delete the Classic agents, the aliases and `setup-bedrock-agent.py`.

## Acceptance criteria

Fixed before the first comparison run, as for a feasibility study. A failed run is recorded and re-run with a stated
condition; the criteria are not edited afterwards.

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

## Verified so far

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
- Not verified: the bot client against the runtime, cost, the criteria of the table above.

## Rollback

Until step 6, Classic is untouched. The bot goes back with `agent.type: classic` in `bots.yaml` and a restart.
The runtime can be switched off with `bedrockStack.agentRuntime.enabled` unset.

## Reference

- AgentCore Runtime permissions: https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-permissions.html
- Strands Agents SDK: https://strandsagents.com
