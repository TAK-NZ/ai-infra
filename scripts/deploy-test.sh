#!/bin/bash
# Deploy the ai-infra stacks of Test (TAK stack in us-west-2, Bedrock stack in ap-southeast-2).
#
# Test needs values that cdk.json (which carries the Demo ids) does not hold: the stack name, the Sydney agent and
# knowledge base for the bot role allow-list, the provisioner and the alarm email. They come from
# config/examples/test.cdk-context.json and the defaults below. Leaving one out of a hand-typed command changes the
# stack: without the agent and knowledge base ids the bot role loses access to the Test agent, and without the
# alarm email the subscription is removed.
#
# Usage:
#   scripts/deploy-test.sh [--dry-run | --diff] bot|bedrock|all [-- <extra cdk arguments>]
#
#   bot       TAK-<stackName>-AiInfra
#   bedrock   TAK-<stackName>-AiInfraBedrock
#   all       bedrock first, then bot
#   --dry-run print the commands and run nothing (also with --diff)
#   --diff    run `cdk diff` instead of `cdk deploy`: shows what a deploy would change and changes no stack
#             (it still publishes the template to the CDK bootstrap bucket)
#
# Environment (defaults in brackets):
#   TEST_ACCOUNT_ID       Account the script refuses to leave [453572736517]
#   TAK_REGION            Region of the TAK stack [us-west-2]
#   ALARM_EMAIL           Alarm topic subscriber [admin@tak.nz]. Every deploy of the bot stack must pass the same address
#   PROVISIONER_REVISION  Any value; a new one runs the Authentik provisioner again [3]
#
# AWS_PROFILE selects the account. The script checks that it is the Test account before it deploys.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(dirname "$SCRIPT_DIR")"
CONTEXT_FILE="$REPO_DIR/config/examples/test.cdk-context.json"
TEST_ACCOUNT_ID=${TEST_ACCOUNT_ID:-453572736517}
TAK_REGION=${TAK_REGION:-us-west-2}
ALARM_EMAIL=${ALARM_EMAIL:-admin@tak.nz}
PROVISIONER_REVISION=${PROVISIONER_REVISION:-3}

usage() {
    sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d' | sed 's/^# \{0,1\}//'
    exit "${1:-1}"
}

DRY_RUN=false
DIFF=false
TARGET=""
EXTRA=()
while [ $# -gt 0 ]; do
    case "$1" in
        --dry-run) DRY_RUN=true ;;
        --diff) DIFF=true ;;
        -h|--help) usage 0 ;;
        --) shift; EXTRA=("$@"); break ;;
        bot|bedrock|all) TARGET="$1" ;;
        *) echo "Error: unknown argument: $1" >&2; usage ;;
    esac
    shift
done
[ -n "$TARGET" ] || usage

command -v jq >/dev/null || { echo "Error: jq is needed to read $CONTEXT_FILE" >&2; exit 1; }
STACK_NAME=$(jq -r '.context.test.stackName // empty' "$CONTEXT_FILE")
BEDROCK_REGION=$(jq -r '.context.test.bedrock.region // empty' "$CONTEXT_FILE")
AGENT_IDS=$(jq -r '(.context.test.bedrock.agentIds // []) | join(",")' "$CONTEXT_FILE")
KB_IDS=$(jq -r '(.context.test.bedrock.knowledgeBaseIds // []) | join(",")' "$CONTEXT_FILE")
# Optional: the AgentCore runtimes the bot role may invoke. Left out of the command when the list is empty.
RUNTIME_IDS=$(jq -r '(.context.test.bedrock.agentRuntimeIds // []) | join(",")' "$CONTEXT_FILE")
# Test runs the agent as an AgentCore Runtime. A Bedrock stack deploy without this setting would remove the runtime.
RUNTIME_ENABLED=$(jq -r '.context.test.bedrockStack.agentRuntime.enabled // false' "$CONTEXT_FILE")
for pair in "stackName:$STACK_NAME" "bedrock.region:$BEDROCK_REGION" "bedrock.agentIds:$AGENT_IDS" "bedrock.knowledgeBaseIds:$KB_IDS"; do
    if [ -z "${pair#*:}" ]; then
        echo "Error: ${pair%%:*} is empty in $CONTEXT_FILE" >&2
        exit 1
    fi
done

COMMON=(--context envType=dev-test --context "stackName=$STACK_NAME" --context "tak-project=TAK on AWS" --context tak-component=AiInfra
        --context "tak-region=$TAK_REGION" --context "bedrockRegion=$BEDROCK_REGION")
BOT_STACK="TAK-$STACK_NAME-AiInfra"
BEDROCK_STACK="TAK-$STACK_NAME-AiInfraBedrock"

case "$TARGET" in
    all) STEPS=(bedrock bot) ;;
    *) STEPS=("$TARGET") ;;
esac

if [ "$DRY_RUN" = false ]; then
    ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
    if [ "$ACCOUNT" != "$TEST_ACCOUNT_ID" ]; then
        echo "Error: the credentials are for account $ACCOUNT, not the Test account $TEST_ACCOUNT_ID. Set AWS_PROFILE." >&2
        exit 1
    fi
fi

cd "$REPO_DIR"
# The deploy builds what is checked out. A checkout that is behind origin/main deploys old code, and an old copy of
# this script, which once removed the runtime. Only a warning: deploys of a feature branch are normal.
if git fetch --quiet origin main 2>/dev/null; then
    BEHIND=$(git rev-list --count HEAD..origin/main 2>/dev/null || echo 0)
    if [ "${BEHIND:-0}" -gt 0 ]; then
        echo "WARNING: this checkout ($(git rev-parse --abbrev-ref HEAD)) is $BEHIND commit(s) behind origin/main. Run 'git pull' first unless you mean to deploy it as it is." >&2
    fi
fi
VERB=deploy
APPROVAL=(--require-approval never)
if [ "$DIFF" = true ]; then
    # cdk diff takes the same contexts and has no approval option
    VERB='diff'
    APPROVAL=()
fi
# The command is an array so that a value with spaces ("TAK on AWS") stays one argument
for step in "${STEPS[@]}"; do
    case "$step" in
        bedrock)
            CMD=(npm run cdk "$VERB" -- "$BEDROCK_STACK" "${COMMON[@]}" --context bedrockStackEnabled=true)
            if [ "$RUNTIME_ENABLED" = "true" ]; then CMD+=(--context agentRuntimeEnabled=true); fi ;;
        bot)
            CMD=(npm run cdk "$VERB" -- "$BOT_STACK" "${COMMON[@]}" --context "bedrockAgentIds=$AGENT_IDS" --context "bedrockKnowledgeBaseIds=$KB_IDS"
                 --context provisionerEnabled=true --context "provisionerRevision=$PROVISIONER_REVISION" --context "alarmEmail=$ALARM_EMAIL")
            if [ -n "$RUNTIME_IDS" ]; then CMD+=(--context "bedrockAgentRuntimeIds=$RUNTIME_IDS"); fi ;;
    esac
    CMD+=(${APPROVAL[@]+"${APPROVAL[@]}"} ${EXTRA[@]+"${EXTRA[@]}"})
    echo "==> $step"
    printf '%q ' "${CMD[@]}"; echo
    if [ "$DRY_RUN" = false ]; then
        "${CMD[@]}"
    fi
done
