# TAK-GPT model benchmark harness

Benchmarks Claude models on Amazon Bedrock for the TAK-GPT RELAY agent: speed and accuracy over a set of
emergency-management questions, judged blind by a stronger model. Results and conclusions are in
[docs/TAK_GPT_MODEL_BENCHMARK.md](../../../docs/TAK_GPT_MODEL_BENCHMARK.md).

The harness only reads and invokes: `bedrock-agent-runtime:Retrieve` and `bedrock-runtime:Converse`. It does not
modify any agent, knowledge base or Lambda.

## Settings

No account or resource IDs are stored in the repository. Set them in the environment:

| Variable | Meaning |
|---|---|
| `BENCH_AWS_PROFILE` | AWS CLI profile of the account that owns the knowledge base (optional) |
| `BENCH_REGION` | Region of the knowledge base (default `ap-southeast-2`) |
| `BENCH_KB_ID` | Knowledge base ID the agent uses (required) |

The instruction the models get is `agent/system_prompt.txt`. A file `results/agent_instruction.txt` takes its place, for example the instruction an earlier run used.

## Run

```bash
export BENCH_AWS_PROFILE=... BENCH_KB_ID=...
cd scripts/bedrock/benchmark
python3 benchmark.py run --runs 3        # answers for every model x question x repeat (about 25 min)
python3 benchmark.py refs                # answer key per question from the judge model
python3 benchmark.py judge --workers 8   # blind scoring
python3 benchmark.py report              # tables in results/summary.json and results/summary_table.md
```

`questions.json` holds the sample questions. Candidate models are listed in `MODELS` in `benchmark.py`
(`sonnet-5.5-nothink` uses `thinking: {"type": "between_tools"}`, which is how Sonnet 5.5 turns thinking off).


## Not committed

`results/` raw output (`runs.jsonl`, `judgements.jsonl`, `references.json`, smoke runs, logs) is large, and
`results/rollback/` holds agent configuration backups with account-specific IDs. Both are in `.gitignore`.

## Measuring a change of the system prompt
`prompt_eval.py` runs the real agent code (`agent/relay_agent`, Strands) on your machine with the prompt file you give it, against the knowledge base and the two tool
Lambdas of an existing Bedrock stack (default `TAK-Demo-AiInfraBedrock`). Nothing is deployed. It asks the 37 questions of `questions.json` and the 12 tool questions of
`runtime_questions.json` (route, live data, place, three marker requests), and records the answer, the tools, the tokens, the time and the passages each run retrieved.
The judge is the one above (same rubric and answer keys) and sees the passages of the run (up to 60 of 1,600 characters, `EVIDENCE_PASSAGES` and `EVIDENCE_CHARS`) plus the shared evidence pack. A smaller window made the judge call claims unsupported that a retrieved passage states, so judge every label with the same window; `--version` keeps judgements of another window apart. It needs `results/references.json`
(`benchmark.py refs` builds it) and a Python with `strands-agents` and `boto3` (`agent/requirements.txt`).
```bash
export BENCH_AWS_PROFILE=... BENCH_REGION=ap-southeast-2        # BENCH_STACK names another Bedrock stack
cd scripts/bedrock/benchmark
python3 prompt_eval.py run --label base1 --prompt-file ../../../agent/system_prompt.txt --runs 3
python3 prompt_eval.py run --label base2 --prompt-file ../../../agent/system_prompt.txt --runs 3   # a second baseline shows the noise
python3 prompt_eval.py run --label try --prompt-file /path/to/candidate.txt --runs 3
python3 prompt_eval.py judge --label base1   # and base2, try
python3 prompt_eval.py report --labels base1,base2,try --baseline base1,base2
```
`report` prints one row per label and, for each label that is not a baseline, the nine criteria of
[docs/roadmap/AGENT-PROMPT-TUNING.md](../../../docs/roadmap/AGENT-PROMPT-TUNING.md). Fix your own criteria before the first run. Every stage resumes. A full label is about 150 agent calls
and 111 judge calls (Opus). Temperature is 1.0, so two runs of the same prompt differ; measure the baseline twice. Results (`results/prompt_eval_*`) stay out of git.

## The comparison of Classic and AgentCore (retired)
`runtime_compare.py` ran the Classic agent and the AgentCore Runtime agent through their real interfaces against the eight criteria of
[docs/roadmap/AGENTCORE-MIGRATION.md](../../../docs/roadmap/AGENTCORE-MIGRATION.md). The results are on that page. The script and `agent_compare.py`
were removed with Bedrock Agents Classic (they need the Classic agent); they are in git history up to commit `3371cca`.
`runtime_questions.json` stays: the 12 tool questions (route, live data, place or address, marker) and the 5 follow-up pairs of that run.
They are a ready set to ask the runtime again, for example after a change of the model or the prompt, with
`scripts/bedrock/check-runtime.py` (add `--session` for a follow-up pair).
