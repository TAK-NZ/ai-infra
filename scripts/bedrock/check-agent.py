#!/usr/bin/env python3
"""
Ask a Bedrock agent one or more questions through an alias and show the answer, the tools it used
and the knowledge base lookups. Read-only: it sends questions and changes nothing.
The AWS CLI has no invoke-agent command, so this replaces it for the post-deploy check.
Usage:
  python3 scripts/bedrock/check-agent.py --agent-id <id> --alias-id <id> [--region ap-southeast-2] \
    [--profile <profile>] "What is the role of NEMA?" "Drive time from Wellington to Napier?"
A tool that returns control to the caller (create_tak_map_marker) is shown as RETURN_CONTROL with its
parameters; the script does not answer it.
"""
import argparse
import sys
import time
import uuid
import boto3
DEFAULT_REGION = "ap-southeast-2"
MAX_ANSWER_CHARS = 1500
def read_stream(events):
    """Collect the answer text, tool names, knowledge base lookups and returned-control calls."""
    result = {"text": "", "tools": [], "kb_lookups": 0, "return_control": []}
    for event in events:
        if "chunk" in event:
            result["text"] += event["chunk"]["bytes"].decode("utf-8")
        if "returnControl" in event:
            for item in event["returnControl"].get("invocationInputs", []):
                call = item.get("functionInvocationInput") or item.get("apiInvocationInput") or {}
                parameters = {p.get("name"): p.get("value") for p in call.get("parameters", [])}
                result["return_control"].append({"function": call.get("function"), "parameters": parameters})
        orchestration = event.get("trace", {}).get("trace", {}).get("orchestrationTrace", {})
        invocation = orchestration.get("invocationInput", {})
        action = invocation.get("actionGroupInvocationInput")
        if action:
            result["tools"].append(action.get("function") or action.get("apiPath"))
        if "knowledgeBaseLookupInput" in invocation:
            result["kb_lookups"] += 1
    return result
def ask(client, agent_id, alias_id, question):
    started = time.time()
    response = client.invoke_agent(
        agentId=agent_id,
        agentAliasId=alias_id,
        sessionId="check-" + uuid.uuid4().hex[:8],
        inputText=question,
        enableTrace=True,
    )
    result = read_stream(response["completion"])
    result["seconds"] = time.time() - started
    return result
def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--agent-id", required=True)
    parser.add_argument("--alias-id", required=True)
    parser.add_argument("--region", default=DEFAULT_REGION)
    parser.add_argument("--profile")
    parser.add_argument("questions", nargs="+")
    args = parser.parse_args(argv)
    session = boto3.Session(profile_name=args.profile, region_name=args.region)
    client = session.client("bedrock-agent-runtime")
    failed = False
    for question in args.questions:
        print(f"### {question}")
        try:
            result = ask(client, args.agent_id, args.alias_id, question)
        except Exception as error:  # report every question, then exit non-zero
            failed = True
            print(f"ERROR {type(error).__name__}: {str(error)[:400]}\n")
            continue
        print(f"({result['seconds']:.1f}s) tools={result['tools']} kb_lookups={result['kb_lookups']}")
        for call in result["return_control"]:
            print(f"RETURN_CONTROL {call['function']} {call['parameters']}")
        print(result["text"][:MAX_ANSWER_CHARS] + "\n")
    return 1 if failed else 0
if __name__ == "__main__":
    sys.exit(main())
