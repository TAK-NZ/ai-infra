#!/usr/bin/env python3
"""
Compare the Classic Bedrock agent with the AgentCore Runtime agent through their real interfaces
(`InvokeAgent` on the alias, `InvokeAgentRuntime`) against the acceptance criteria of
docs/roadmap/AGENTCORE-MIGRATION.md. The harness only invokes agents and the judge model. It changes nothing.

Settings come from the environment, so no account or resource IDs live in the repository:
  BENCH_AWS_PROFILE      AWS CLI profile of the account that owns both agents (optional)
  BENCH_REGION           region of the agents (default ap-southeast-2)
  BENCH_KB_ID            knowledge base of the agents (needed by `refs` and `judge`, which reuse benchmark.py)
  BENCH_AGENT_ID, BENCH_AGENT_ALIAS_ID   the Classic agent and its `live` alias
  BENCH_RUNTIME_ARN      the AgentCore runtime (BedrockAgentRuntimeArn output of the Bedrock stack)

Stages:
  run      both agents answer the 37 knowledge base questions and the 12 tool questions, N times each
                                                                  -> results/runtime_runs.jsonl
  memory   5 pairs of a question and a follow-up in one session    -> results/runtime_memory.jsonl
  cold     first call of a new session against a warm call          -> results/runtime_cold.jsonl
  soak     a row of calls to the runtime, errors counted            -> results/runtime_soak.jsonl
  judge    blind scores of the knowledge base answers and the follow-ups   -> results/runtime_judgements.jsonl
  report   the criteria with their numbers                          -> results/runtime_summary.md

Every stage resumes: finished work is skipped. Run `run`, `memory`, `cold`, `soak`, then `judge`, then `report`.
"""
import argparse
import json
import math
import os
import re
import statistics
import sys
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
RESULTS = HERE / "results"
ATTEMPTS = 2  # the bot tries an agent call twice before the user sees an error
LATENCY_MEDIAN_RATIO = 1.3
LATENCY_P95_RATIO = 1.5
COLD_START_EXTRA_SECONDS = 10.0
QUALITY_RATIO = 0.95
TOOL_CHOICE_RATE = 0.90
COST_RATIO = 1.5
MEMORY_PAIRS_NEEDED = 4
# Cost is compared in units of input tokens. The two agents use one model, so only the ratio of the
# output price to the input price matters: Anthropic models list it at 5.
OUTPUT_TOKEN_WEIGHT = 5
COT_TYPE_PATTERN = re.compile(r"^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$")
_lock = threading.Lock()


def env(name, required=False, default=None):
    value = os.environ.get(name, default)
    if required and not value:
        sys.exit(f"Set {name} (see the top of runtime_compare.py)")
    return value


def append_jsonl(path, record):
    with _lock, open(path, "a", encoding="utf-8") as handle:
        handle.write(json.dumps(record, ensure_ascii=False) + "\n")


def read_jsonl(path):
    path = Path(path)
    if not path.exists():
        return []
    with open(path, encoding="utf-8") as handle:
        return [json.loads(line) for line in handle if line.strip()]


# ---------------------------------------------------------------- the two agents
class RuntimeAgent:
    """AgentCore Runtime over InvokeAgentRuntime."""

    name = "agentcore"

    def __init__(self, session, runtime_arn):
        self.client = session.client("bedrock-agentcore")
        self.arn = runtime_arn

    def ask(self, text, session_id):
        response = self.client.invoke_agent_runtime(
            agentRuntimeArn=self.arn,
            runtimeSessionId=session_id,
            payload=json.dumps({"prompt": text}).encode("utf-8"),
            contentType="application/json",
            accept="application/json",
        )
        body = json.loads(response["response"].read())
        usage = body.get("usage") or {}
        return {
            "answer": str(body.get("text", "")),
            "tools": list(body.get("tools") or []),
            "markers": list(body.get("markers") or []),
            "input_tokens": usage.get("inputTokens"),
            "output_tokens": usage.get("outputTokens"),
            "runtime_ms": body.get("durationMs"),
        }


class ClassicAgent:
    """Bedrock Agents Classic over InvokeAgent, answering the marker call the way the bot does."""

    name = "classic"

    def __init__(self, session, agent_id, alias_id):
        self.client = session.client("bedrock-agent-runtime")
        self.agent_id = agent_id
        self.alias_id = alias_id

    def ask(self, text, session_id):
        result = {"answer": "", "tools": [], "markers": [], "input_tokens": 0, "output_tokens": 0, "runtime_ms": None}
        state = None
        for _ in range(5):
            params = {"agentId": self.agent_id, "agentAliasId": self.alias_id, "sessionId": session_id, "inputText": text if state is None else "", "enableTrace": True}
            if state is not None:
                params["sessionState"] = state
            events = self.client.invoke_agent(**params)["completion"]
            piece = parse_classic_events(events)
            result["answer"] += piece["answer"]
            result["tools"] += piece["tools"]
            result["input_tokens"] += piece["input_tokens"]
            result["output_tokens"] += piece["output_tokens"]
            if not piece["return_control"]:
                return result
            invocation_id, calls = piece["return_control"]
            outcomes = []
            for call in calls:
                result["markers"].append(call["parameters"])
                outcomes.append({"functionResult": {"actionGroup": call["actionGroup"], "function": call["function"],
                                                    "responseBody": {"TEXT": {"body": json.dumps({"status": "success", "report": "Created the marker"})}}}})
            state = {"invocationId": invocation_id, "returnControlInvocationResults": outcomes}
        return result


def parse_classic_events(events):
    """Answer text, the tools that ran, the tokens, and a RETURN_CONTROL request, from the event stream of InvokeAgent."""
    piece = {"answer": "", "tools": [], "input_tokens": 0, "output_tokens": 0, "return_control": None}
    for event in events:
        if "chunk" in event:
            piece["answer"] += event["chunk"]["bytes"].decode("utf-8")
        if "returnControl" in event:
            control = event["returnControl"]
            calls = []
            for item in control.get("invocationInputs", []):
                call = item.get("functionInvocationInput") or {}
                parameters = {p.get("name"): p.get("value") for p in call.get("parameters", [])}
                piece["tools"].append(call.get("function"))
                calls.append({"actionGroup": call.get("actionGroup"), "function": call.get("function"), "parameters": parameters})
            piece["return_control"] = (control.get("invocationId"), calls)
        orchestration = event.get("trace", {}).get("trace", {}).get("orchestrationTrace", {})
        invocation = orchestration.get("invocationInput", {})
        action = invocation.get("actionGroupInvocationInput")
        if action and action.get("function"):
            piece["tools"].append(action["function"])
        if "knowledgeBaseLookupInput" in invocation:
            piece["tools"].append("search_knowledge_base")
        usage = orchestration.get("modelInvocationOutput", {}).get("metadata", {}).get("usage", {})
        piece["input_tokens"] += int(usage.get("inputTokens", 0))
        piece["output_tokens"] += int(usage.get("outputTokens", 0))
    return piece


def ask_with_attempts(agent, text, session_id):
    """Two attempts like the bot. Returns the record fields, with `error` set only when both failed."""
    started = time.perf_counter()
    first_error = None
    for attempt in range(1, ATTEMPTS + 1):
        try:
            result = agent.ask(text, session_id)
            result.update(error=None, first_attempt_error=first_error, attempts=attempt)
            break
        except Exception as error:  # noqa: BLE001 - every failure is a data point
            first_error = first_error or f"{type(error).__name__}: {str(error)[:120]}"
            result = {"answer": "", "tools": [], "markers": [], "input_tokens": None, "output_tokens": None, "runtime_ms": None,
                      "error": f"{type(error).__name__}: {str(error)[:200]}", "first_attempt_error": first_error, "attempts": attempt}
            time.sleep(2)
    result["seconds"] = time.perf_counter() - started
    if result["error"] is None and result["answer"].startswith("Error:"):
        result["error"] = result["answer"][:200]
    return result


def new_session(prefix="cmp"):
    return f"{prefix}-{uuid.uuid4().hex}"


# ---------------------------------------------------------------- pure checks (unit tested)
def marker_is_valid(marker):
    """The checks of the bot's marker tool: a type, a callsign and in-range coordinates."""
    try:
        marker_type = str(marker.get("type", "")).strip()
        lat, lon = float(marker.get("lat")), float(marker.get("lon"))
    except (TypeError, ValueError):
        return False
    type_ok = marker_type != "" and ("-" not in marker_type or COT_TYPE_PATTERN.match(marker_type) is not None)
    return type_ok and str(marker.get("callsign", "")).strip() != "" and abs(lat) <= 90 and abs(lon) <= 180


def percentile(values, fraction):
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(round(fraction * (len(ordered) - 1))))]


def mean(values):
    values = [v for v in values if v is not None]
    return statistics.fmean(values) if values else None


def cost_units(record):
    """Tokens as input-token units (output tokens weighted), or None when the agent reported none."""
    if record.get("input_tokens") is None or record.get("output_tokens") is None:
        return None
    return record["input_tokens"] + OUTPUT_TOKEN_WEIGHT * record["output_tokens"]


def judge_score(judgement):
    return statistics.fmean([judgement["correctness"], judgement["completeness"], judgement["groundedness"]])


def evaluate(runs, judgements, memory, cold, soak, memory_judgements):
    """The eight criteria as {number: (passed or None, text)}. None means there is no data yet."""
    out = {}
    by = lambda agent, kind=None: [r for r in runs if r["agent"] == agent and (kind is None or r["set"] == kind)]  # noqa: E731
    # 1 quality
    scores = {}
    for agent in ("classic", "agentcore"):
        values = [judge_score(j) for j in judgements if j.get("set") == "kb" and j["agent"] == agent]
        scores[agent] = mean(values)
    if scores["classic"] and scores["agentcore"] is not None:
        ratio = scores["agentcore"] / scores["classic"]
        out[1] = (ratio >= QUALITY_RATIO, f"AgentCore {scores['agentcore']:.2f} of 5, Classic {scores['classic']:.2f}: ratio {ratio:.2f} (needs {QUALITY_RATIO:.2f})")
    else:
        out[1] = (None, "no judged answers yet")
    # 2 tool choice
    tool_stats = {}
    for agent in ("classic", "agentcore"):
        answered = [r for r in by(agent, "tools") if r["error"] is None]
        tool_stats[agent] = (len(answered), sum(any(t in r["tools"] for t in r["expect"]) for r in answered), sum(1 for r in answered if not r["tools"]))
    total, hits, without = tool_stats["agentcore"]
    if total:
        rate = hits / total
        classic = f"; Classic {tool_stats['classic'][1]}/{tool_stats['classic'][0]}" if tool_stats["classic"][0] else ""
        out[2] = (rate >= TOOL_CHOICE_RATE and without == 0, f"AgentCore {hits}/{total} runs called the expected tool ({rate:.0%}, needs {TOOL_CHOICE_RATE:.0%}), {without} without any tool{classic}")
    else:
        out[2] = (None, "no tool runs yet")
    # 3 markers
    marker_runs = [r for r in by("agentcore", "tools") if r.get("marker") and r["error"] is None]
    if marker_runs:
        good = [r for r in marker_runs if len(r["markers"]) == 1 and marker_is_valid(r["markers"][0])]
        out[3] = (len(good) == len(marker_runs), f"{len(good)} of {len(marker_runs)} marker requests returned one valid marker")
    else:
        out[3] = (None, "no marker runs yet")
    # 4 latency
    latencies = {agent: [r["seconds"] for r in by(agent) if r["error"] is None] for agent in ("classic", "agentcore")}
    if latencies["classic"] and latencies["agentcore"]:
        med = statistics.median(latencies["agentcore"]) / statistics.median(latencies["classic"])
        p95 = percentile(latencies["agentcore"], 0.95) / percentile(latencies["classic"], 0.95)
        out[4] = (med <= LATENCY_MEDIAN_RATIO and p95 <= LATENCY_P95_RATIO,
                  f"median {statistics.median(latencies['agentcore']):.1f}s against {statistics.median(latencies['classic']):.1f}s (x{med:.2f}, needs <= {LATENCY_MEDIAN_RATIO}); "
                  f"p95 {percentile(latencies['agentcore'], 0.95):.1f}s against {percentile(latencies['classic'], 0.95):.1f}s (x{p95:.2f}, needs <= {LATENCY_P95_RATIO})")
    else:
        out[4] = (None, "no latency data yet")
    # 5 cold start: read strictly, so every trial has to stay within the limit
    if cold:
        extras = [c["cold_seconds"] - c["warm_seconds"] for c in cold if c.get("error") is None]
        if extras:
            out[5] = (max(extras) <= COLD_START_EXTRA_SECONDS,
                      f"the first call of a session took at most {max(extras):.1f}s more than a warm call over {len(extras)} trials (median {statistics.median(extras):.1f}s; needs every trial <= {COLD_START_EXTRA_SECONDS:.0f}s)")
        else:
            out[5] = (False, "every cold-start trial failed")
    else:
        out[5] = (None, "no cold-start trials yet")
    # 6 reliability
    if soak:
        failed = [s for s in soak if s["error"] is not None]
        first = [s for s in soak if s.get("first_attempt_error")]
        out[6] = (len(failed) == 0, f"{len(soak)} calls in a row, {len(failed)} errors reached the user, {len(first)} calls needed a second attempt")
    else:
        out[6] = (None, "no soak calls yet")
    # 7 cost
    units = {agent: mean([cost_units(r) for r in by(agent) if r["error"] is None]) for agent in ("classic", "agentcore")}
    if units["classic"] and units["agentcore"] is not None:
        ratio = units["agentcore"] / units["classic"]
        out[7] = (ratio <= COST_RATIO, f"{units['agentcore']:.0f} input-token units per call against {units['classic']:.0f} (x{ratio:.2f}, needs <= {COST_RATIO}; one output token counts as {OUTPUT_TOKEN_WEIGHT})")
    else:
        out[7] = (None, "no token counts yet")
    # 8 memory
    if memory_judgements:
        right = [m for m in memory_judgements if m["agent"] == "agentcore" and m.get("correct")]
        total = [m for m in memory_judgements if m["agent"] == "agentcore"]
        out[8] = (len(right) >= MEMORY_PAIRS_NEEDED, f"{len(right)} of {len(total)} follow-ups used the earlier answer (needs {MEMORY_PAIRS_NEEDED})")
    else:
        out[8] = (None, "no judged follow-ups yet")
    return out


def render_report(results):
    lines = ["# AgentCore Runtime against Classic: criteria", "", "| # | Criterion | Result | Numbers |", "|---|---|---|---|"]
    names = {1: "Answer quality", 2: "Tool choice", 3: "Markers", 4: "Latency", 5: "Cold start", 6: "Reliability", 7: "Cost per call", 8: "Session memory"}
    for number in range(1, 9):
        passed, text = results[number]
        mark = "no data" if passed is None else ("pass" if passed else "FAIL")
        lines.append(f"| {number} | {names[number]} | {mark} | {text} |")
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------- stages
def make_agents():
    import boto3  # noqa: PLC0415 - the pure parts are used without boto3

    session = boto3.Session(profile_name=env("BENCH_AWS_PROFILE"), region_name=env("BENCH_REGION", default="ap-southeast-2"))
    return {
        "classic": ClassicAgent(session, env("BENCH_AGENT_ID", True), env("BENCH_AGENT_ALIAS_ID", True)),
        "agentcore": RuntimeAgent(session, env("BENCH_RUNTIME_ARN", True)),
    }


def load_questions():
    kb = [{"set": "kb", "id": q["id"], "cat": q["cat"], "q": q["q"]} for q in json.loads((HERE / "questions.json").read_text(encoding="utf-8"))]
    extra = json.loads((HERE / "runtime_questions.json").read_text(encoding="utf-8"))
    tools = [{"set": "tools", "id": q["id"], "cat": q["cat"], "q": q["q"], "expect": q["expect"], "marker": bool(q.get("marker"))} for q in extra["tools"]]
    return kb, tools, extra["memory"]


def cmd_run(args):
    RESULTS.mkdir(exist_ok=True)
    kb, tools, _ = load_questions()
    questions = {"kb": kb, "tools": tools, "all": kb + tools}[args.set]
    if args.limit:
        questions = questions[: args.limit]
    out = RESULTS / "runtime_runs.jsonl"
    done = {(r["agent"], r["id"], r["run"]) for r in read_jsonl(out)}
    agents = make_agents()
    print(f"questions: {len(questions)} | runs each: {args.runs} | agents: {list(agents)} | out: {out.name}")

    def worker(name, agent):
        # Repeats are interleaved (run 1 for every question, then run 2) so time-of-day drift spreads evenly.
        for run in range(1, args.runs + 1):
            for q in questions:
                if (name, q["id"], run) in done:
                    continue
                record = ask_with_attempts(agent, q["q"], new_session())
                record.update(agent=name, set=q["set"], id=q["id"], cat=q["cat"], question=q["q"], run=run, ts=time.strftime("%Y-%m-%dT%H:%M:%S"),
                              expect=q.get("expect", []), marker=q.get("marker", False))
                append_jsonl(out, record)
                status = ("ERR " + record["error"][:60]) if record["error"] else f"{record['seconds']:5.1f}s tools={record['tools']}"
                print(f"[{name:9}] run{run} {q['id']:9} {status}", flush=True)

    # One thread per agent: the agents run side by side, each agent's calls one after the other
    with ThreadPoolExecutor(max_workers=len(agents)) as pool:
        for future in [pool.submit(worker, name, agent) for name, agent in agents.items()]:
            future.result()


def cmd_memory(args):
    _, _, pairs = load_questions()
    out = RESULTS / "runtime_memory.jsonl"
    done = {(r["agent"], r["id"]) for r in read_jsonl(out)}
    for name, agent in make_agents().items():
        for pair in pairs:
            if (name, pair["id"]) in done:
                continue
            session_id = new_session("mem")
            first = ask_with_attempts(agent, pair["first"], session_id)
            follow = ask_with_attempts(agent, pair["follow"], session_id)
            append_jsonl(out, {"agent": name, "id": pair["id"], "first": pair["first"], "follow": pair["follow"], "check": pair["check"],
                               "first_answer": first["answer"], "follow_answer": follow["answer"], "follow_markers": follow["markers"],
                               "error": first["error"] or follow["error"]})
            print(f"[{name:9}] {pair['id']} {follow['seconds']:.1f}s")


COLD_QUESTION = "Reply with the single word OK."


def cmd_cold(args):
    out = RESULTS / "runtime_cold.jsonl"
    agent = make_agents()["agentcore"]
    done = len(read_jsonl(out))
    for trial in range(done + 1, args.trials + 1):
        session_id = new_session("cold")
        cold = ask_with_attempts(agent, COLD_QUESTION, session_id)
        warm = ask_with_attempts(agent, COLD_QUESTION, session_id)
        record = {"trial": trial, "cold_seconds": cold["seconds"], "warm_seconds": warm["seconds"], "error": cold["error"] or warm["error"]}
        append_jsonl(out, record)
        print(f"trial {trial}: first {cold['seconds']:.1f}s, warm {warm['seconds']:.1f}s")


def cmd_soak(args):
    out = RESULTS / "runtime_soak.jsonl"
    agent = make_agents()["agentcore"]
    kb, tools, _ = load_questions()
    mix = [q["q"] for q in (kb[:10] + tools)]
    done = len(read_jsonl(out))
    for call in range(done + 1, args.calls + 1):
        record = ask_with_attempts(agent, mix[(call - 1) % len(mix)], new_session("soak"))
        append_jsonl(out, {"call": call, "seconds": record["seconds"], "error": record["error"], "first_attempt_error": record.get("first_attempt_error"), "attempts": record["attempts"]})
        status = ("ERR " + record["error"][:60]) if record["error"] else "%.1fs" % record["seconds"]
        print(f"call {call}: {status}", flush=True)


MEMORY_JUDGE_PROMPT = """You check whether a chatbot used the earlier turn of a conversation to answer a follow-up.
FIRST QUESTION: {first}
FIRST ANSWER: {first_answer}
FOLLOW-UP QUESTION: {follow}
FOLLOW-UP ANSWER: {follow_answer}
FOLLOW-UP MARKERS (map markers the bot was asked to place): {markers}
WHAT A CORRECT FOLLOW-UP DOES: {check}
Respond with a single JSON object and nothing else: {{"correct": true or false, "rationale": "one sentence"}}"""


def cmd_judge(args):
    os.environ.setdefault("BENCH_KB_ID", env("BENCH_KB_ID", True))
    sys.path.insert(0, str(HERE))
    import benchmark as B  # noqa: PLC0415 - needs the BENCH_* settings and AWS access

    ref_path = RESULTS / "references.json"
    if not ref_path.exists():
        print("Building the answer keys first (benchmark.py refs)")
        B.cmd_refs(argparse.Namespace(workers=args.workers))
    refs = json.loads(ref_path.read_text(encoding="utf-8"))
    out = RESULTS / "runtime_judgements.jsonl"
    done = {(j["agent"], j["id"], j["run"]) for j in read_jsonl(out) if j["kind"] == "answer"}
    todo = [r for r in read_jsonl(RESULTS / "runtime_runs.jsonl") if r["set"] == "kb" and (r["agent"], r["id"], r["run"]) not in done and r["id"] in refs]
    print(f"Judging {len(todo)} answers with {B.JUDGE_MODEL}")

    def judge(record):
        ref = refs[record["id"]]
        if not record["answer"]:
            return {"correctness": 1, "completeness": 1, "groundedness": 1, "hallucination": False, "refusal": "none", "no_answer": True}
        prompt = B.JUDGE_PROMPT.format(question=record["question"], answerable=ref.get("answerable"), facts="\n".join(f"- {f}" for f in ref.get("key_facts", [])),
                                       notes=ref.get("notes", ""), evidence=B.render_evidence(B.dedupe_chunks(ref["evidence"])[:14], 1200), answer=record["answer"])
        result, _ = B.judge_call(prompt)
        return result

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        for record, future in [(r, pool.submit(judge, r)) for r in todo]:
            try:
                append_jsonl(out, {**future.result(), "kind": "answer", "set": "kb", "agent": record["agent"], "id": record["id"], "run": record["run"]})
            except Exception as error:  # noqa: BLE001
                print(f"  judge failed {record['agent']} {record['id']} run{record['run']}: {error}")
    done_memory = {(j["agent"], j["id"]) for j in read_jsonl(out) if j["kind"] == "memory"}
    for record in read_jsonl(RESULTS / "runtime_memory.jsonl"):
        if (record["agent"], record["id"]) in done_memory:
            continue
        prompt = MEMORY_JUDGE_PROMPT.format(first=record["first"], first_answer=record["first_answer"], follow=record["follow"],
                                            follow_answer=record["follow_answer"], markers=json.dumps(record["follow_markers"]), check=record["check"])
        result, _ = B.judge_call(prompt)
        append_jsonl(out, {**result, "kind": "memory", "agent": record["agent"], "id": record["id"]})


def cmd_report(args):
    judgements = read_jsonl(RESULTS / "runtime_judgements.jsonl")
    results = evaluate(read_jsonl(RESULTS / "runtime_runs.jsonl"), [j for j in judgements if j["kind"] == "answer"], read_jsonl(RESULTS / "runtime_memory.jsonl"),
                       read_jsonl(RESULTS / "runtime_cold.jsonl"), read_jsonl(RESULTS / "runtime_soak.jsonl"), [j for j in judgements if j["kind"] == "memory"])
    text = render_report(results)
    (RESULTS / "runtime_summary.md").write_text(text, encoding="utf-8")
    print(text)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    run = sub.add_parser("run")
    run.add_argument("--runs", type=int, default=3)
    run.add_argument("--set", choices=["kb", "tools", "all"], default="all")
    run.add_argument("--limit", type=int, default=0, help="Only the first N questions (a smoke test)")
    run.set_defaults(func=cmd_run)
    sub.add_parser("memory").set_defaults(func=cmd_memory)
    cold = sub.add_parser("cold")
    cold.add_argument("--trials", type=int, default=5)
    cold.set_defaults(func=cmd_cold)
    soak = sub.add_parser("soak")
    soak.add_argument("--calls", type=int, default=50)
    soak.set_defaults(func=cmd_soak)
    judge = sub.add_parser("judge")
    judge.add_argument("--workers", type=int, default=6)
    judge.set_defaults(func=cmd_judge)
    sub.add_parser("report").set_defaults(func=cmd_report)
    args = parser.parse_args(argv)
    args.func(args)


if __name__ == "__main__":
    main()
