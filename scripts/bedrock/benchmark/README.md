# TAK-GPT model benchmark harness

Benchmarks Claude models on Amazon Bedrock for the TAK-GPT RELAY agent: speed and accuracy over a set of
emergency-management questions, judged blind by a stronger model. Results and conclusions are in
[docs/TAK_GPT_MODEL_BENCHMARK.md](../../../docs/TAK_GPT_MODEL_BENCHMARK.md).

The harness only reads and invokes: `bedrock-agent:GetAgentVersion`, `bedrock-agent-runtime:Retrieve`,
`bedrock-runtime:Converse`. It does not modify any agent, knowledge base or Lambda.

## Settings

No account or resource IDs are stored in the repository. Set them in the environment:

| Variable | Meaning |
|---|---|
| `BENCH_AWS_PROFILE` | AWS CLI profile of the account that owns the agent (optional) |
| `BENCH_REGION` | Region of the agent and knowledge base (default `ap-southeast-2`) |
| `BENCH_KB_ID` | Knowledge base ID the agent uses (required) |
| `BENCH_AGENT_ID`, `BENCH_AGENT_VERSION` | Agent and version to copy the instruction from. Alternatively put the instruction text in `results/agent_instruction.txt` |

## Run

```bash
export BENCH_AWS_PROFILE=... BENCH_KB_ID=... BENCH_AGENT_ID=... BENCH_AGENT_VERSION=...
cd scripts/bedrock/benchmark
python3 benchmark.py run --runs 3        # answers for every model x question x repeat (about 25 min)
python3 benchmark.py refs                # answer key per question from the judge model
python3 benchmark.py judge --workers 8   # blind scoring
python3 benchmark.py report              # tables in results/summary.json and results/summary_table.md
```

`questions.json` holds the sample questions. Candidate models are listed in `MODELS` in `benchmark.py`
(`sonnet-5.5-nothink` uses `thinking: {"type": "between_tools"}`, which is how Sonnet 5.5 turns thinking off).

`agent_compare.py` compares the old three-query travel rule with the `route_between` tool, calling the real Lambda code
locally (`COMPARE_REPS` sets the repeat count, `COMPARE_MODEL` the model).

## Not committed

`results/` raw output (`runs.jsonl`, `judgements.jsonl`, `references.json`, smoke runs, logs) is large, and
`results/rollback/` holds agent configuration backups with account-specific IDs. Both are in `.gitignore`.

## Comparing the Classic agent with the AgentCore Runtime agent
`runtime_compare.py` runs both agents through their real interfaces (`InvokeAgent` on the alias, `InvokeAgentRuntime`) against the
eight criteria of [docs/roadmap/AGENTCORE-MIGRATION.md](../../../docs/roadmap/AGENTCORE-MIGRATION.md). It only invokes agents and the
judge model. The questions of `runtime_questions.json` (12 tool questions, 5 follow-up pairs) were fixed before the first run.
```bash
export BENCH_AWS_PROFILE=... BENCH_KB_ID=... BENCH_AGENT_ID=... BENCH_AGENT_ALIAS_ID=... BENCH_RUNTIME_ARN=...
cd scripts/bedrock/benchmark
python3 runtime_compare.py run --runs 3      # 37 + 12 questions, both agents (about 25 minutes)
python3 runtime_compare.py memory            # 5 follow-up pairs
python3 runtime_compare.py cold --trials 5   # first call of a session against a warm call
python3 runtime_compare.py soak --calls 50   # 50 calls in a row
python3 runtime_compare.py judge             # answer keys, blind scores, follow-ups
python3 runtime_compare.py report            # results/runtime_summary.md
```
Each stage resumes. A call is tried twice, like the bot does, and only a failure of both attempts counts as an error. Criterion 5 is read
strictly: every cold-start trial has to stay within the limit. Cost is compared in input-token units (one output token counts as five),
because the two agents use one model. Raw results (`results/runtime_*.jsonl`) stay out of git.

