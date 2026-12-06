#!/usr/bin/env python3
"""
Ask the RELAY agent in AgentCore Runtime one or more questions and show the answer, the tools it used,
the markers it queued and the time of each call. Read-only: it sends questions and changes nothing.

Usage:
  python3 scripts/bedrock/check-runtime.py --runtime-arn <arn> [--region ap-southeast-2] [--profile <profile>] \
    [--session <id>] [--repeat 3] "What is the role of NEMA?" "Drive time from Wellington to Napier?"

Each question gets a new runtime session (and so a cold start) unless --session is given. With --session, all
questions share that session, which checks that a follow-up uses the earlier answer. The runtime session id has
to be at least 33 characters; a short --session value is padded.
The ARN is the BedrockAgentRuntimeArn output of the TAK-<env>-AiInfraBedrock stack.
"""
import argparse
import json
import statistics
import sys
import time
import uuid

import boto3

DEFAULT_REGION = "ap-southeast-2"
MAX_ANSWER_CHARS = 1500
MIN_SESSION_ID_LENGTH = 33


def session_id(prefix: str = "check") -> str:
    return f"{prefix}-{uuid.uuid4().hex}"


def pad_session_id(value: str) -> str:
    return value if len(value) >= MIN_SESSION_ID_LENGTH else (value + "-" + "0" * MIN_SESSION_ID_LENGTH)[:MIN_SESSION_ID_LENGTH]


def parse_response(raw: bytes) -> dict:
    """The runtime answers `{"text", "markers", "tools"}`. Anything else is shown as the text."""
    try:
        body = json.loads(raw)
    except ValueError:
        return {"text": raw.decode("utf-8", errors="replace"), "markers": [], "tools": [], "malformed": True}
    if not isinstance(body, dict) or "text" not in body:
        return {"text": json.dumps(body), "markers": [], "tools": [], "malformed": True}
    return {"text": str(body["text"]), "markers": body.get("markers") or [], "tools": body.get("tools") or [], "usage": body.get("usage") or {}, "runtimeMs": body.get("durationMs"), "malformed": False}


def ask(client, runtime_arn: str, runtime_session: str, question: str) -> dict:
    started = time.time()
    response = client.invoke_agent_runtime(
        agentRuntimeArn=runtime_arn,
        runtimeSessionId=runtime_session,
        payload=json.dumps({"prompt": question}).encode("utf-8"),
        contentType="application/json",
        accept="application/json",
    )
    raw = response["response"].read()
    result = parse_response(raw)
    result["seconds"] = time.time() - started
    result["session"] = response.get("runtimeSessionId", runtime_session)
    return result


def summary(seconds: list[float]) -> str:
    if not seconds:
        return "no calls"
    ordered = sorted(seconds)
    p95 = ordered[min(len(ordered) - 1, int(round(0.95 * (len(ordered) - 1))))]
    return f"{len(ordered)} calls, median {statistics.median(ordered):.1f}s, p95 {p95:.1f}s, max {ordered[-1]:.1f}s"


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--runtime-arn", required=True)
    parser.add_argument("--region", default=DEFAULT_REGION)
    parser.add_argument("--profile")
    parser.add_argument("--session", help="Use one runtime session for all questions")
    parser.add_argument("--repeat", type=int, default=1, help="Ask every question this many times")
    parser.add_argument("questions", nargs="+")
    args = parser.parse_args(argv)

    client = boto3.Session(profile_name=args.profile, region_name=args.region).client("bedrock-agentcore")
    shared = pad_session_id(args.session) if args.session else None
    failed = False
    times: list[float] = []
    for question in args.questions:
        for run in range(args.repeat):
            label = f"{question}" + (f" (run {run + 1})" if args.repeat > 1 else "")
            print(f"### {label}")
            try:
                result = ask(client, args.runtime_arn, shared or session_id(), question)
            except Exception as error:  # report and go on with the next question
                print(f"FAILED: {type(error).__name__}: {error}")
                failed = True
                continue
            times.append(result["seconds"])
            flag = "  [unexpected response shape]" if result["malformed"] else ""
            usage = result.get("usage") or {}
            tokens = f" tokens={usage.get('inputTokens', 0)}/{usage.get('outputTokens', 0)}" if usage else ""
            inside = f" runtime={result['runtimeMs'] / 1000:.1f}s" if result.get("runtimeMs") else ""
            print(f"({result['seconds']:.1f}s{inside}) tools={result['tools']} markers={len(result['markers'])}{tokens}{flag}")
            text = result["text"]
            print(text if len(text) <= MAX_ANSWER_CHARS else text[:MAX_ANSWER_CHARS] + "...")
            for marker in result["markers"]:
                print("MARKER", json.dumps(marker))
            if result["malformed"] or text.startswith("Error:"):
                failed = True
    print(f"\n{summary(times)}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
