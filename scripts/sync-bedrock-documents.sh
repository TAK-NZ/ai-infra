#!/bin/bash
# Copy the knowledge base documents to the AiInfraBedrock documents bucket and start the ingestion jobs
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_REGION="ap-southeast-2"
DRY_RUN=false
if [ "${1:-}" = "--dry-run" ]; then
    DRY_RUN=true
    shift
fi
usage() {
    echo "Usage: $0 [--dry-run] <environment> --kb <name> [--kb <name> ...] --source-region <region>"
    echo "          [--source-bucket <bucket>] [--region <region>]"
    echo ""
    echo "Copies s3://<source>/bedrock-kb/<name>/ to the documents bucket of the stack"
    echo "TAK-<environment>-AiInfraBedrock and starts one ingestion job per knowledge base."
    echo ""
    echo "  --kb             Knowledge base name from bedrockStack.knowledgeBases (repeatable)"
    echo "  --source-region  Region of the source bucket"
    echo "  --source-bucket  Source bucket. Default: the TAK images bucket in TAK-<environment>-BaseInfra"
    echo "  --region         Region of the AiInfraBedrock stack (default: ${DEFAULT_REGION})"
    echo ""
    echo "Example:"
    echo "  $0 Test --kb nema-cdem --source-region us-west-2"
    echo "  $0 --dry-run Prod --kb nema-cdem --kb other-kb --source-region ap-southeast-6 --source-bucket my-source-bucket"
    echo ""
    echo "Set AWS_PROFILE to choose the AWS account."
}
if [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
    usage
    exit 0
fi
ENVIRONMENT=${1:-}
if [ -z "$ENVIRONMENT" ]; then
    usage
    exit 1
fi
shift
KB_NAMES=()
SOURCE_BUCKET=""
SOURCE_REGION=""
REGION="$DEFAULT_REGION"
while [ $# -gt 0 ]; do
    case "$1" in
        --kb|--source-bucket|--source-region|--region)
            if [ $# -lt 2 ] || [ -z "$2" ]; then
                echo "Error: $1 needs a value"
                exit 1
            fi
            case "$1" in
                --kb) KB_NAMES+=("$2") ;;
                --source-bucket) SOURCE_BUCKET="$2" ;;
                --source-region) SOURCE_REGION="$2" ;;
                --region) REGION="$2" ;;
            esac
            shift 2
            ;;
        *)
            echo "Error: unknown argument: $1"
            usage
            exit 1
            ;;
    esac
done
if [ ${#KB_NAMES[@]} -eq 0 ]; then
    echo "Error: give at least one --kb <name>"
    usage
    exit 1
fi
if [ -z "$SOURCE_REGION" ]; then
    echo "Error: --source-region is required"
    usage
    exit 1
fi
# Same pattern as the CDK stack: 3 to 63 lower-case letters, digits and hyphens, starting and ending with a letter or digit
KB_NAME_PATTERN='^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$'
for kb in "${KB_NAMES[@]}"; do
    if ! [[ "$kb" =~ $KB_NAME_PATTERN ]]; then
        echo "Error: invalid knowledge base name: $kb"
        exit 1
    fi
done

STACK_NAME="TAK-${ENVIRONMENT}-AiInfraBedrock"

# Reads one stack output into OUTPUT_VALUE (empty when the stack has no such output).
# Returns 1 when the stack cannot be read.
fetch_output() {
    local stack=$1 region=$2 key=$3
    OUTPUT_VALUE=""
    local value
    if ! value=$(aws cloudformation describe-stacks \
        --stack-name "$stack" \
        --region "$region" \
        --query "Stacks[0].Outputs[?OutputKey==\`${key}\`].OutputValue" \
        --output text 2>/dev/null); then
        return 1
    fi
    if [ "$value" != "None" ]; then
        OUTPUT_VALUE="$value"
    fi
    return 0
}

# Like fetch_output, but exits when the stack or the output is missing
require_output() {
    local stack=$1 region=$2 key=$3
    if ! fetch_output "$stack" "$region" "$key"; then
        echo "Error: could not read stack ${stack} in ${region}. Deploy the Bedrock stack first."
        exit 1
    fi
    if [ -z "$OUTPUT_VALUE" ]; then
        echo "Error: stack ${stack} in ${region} has no output ${key}"
        exit 1
    fi
}

# nema-cdem -> NemaCdem, the same as knowledgeBaseOutputSuffix() in lib/utils/bedrock-stack.ts
kb_output_suffix() {
    printf '%s' "$1" | tr -cs 'a-zA-Z0-9' '\n' |
        awk 'length($0) > 0 { printf "%s%s", toupper(substr($0, 1, 1)), tolower(substr($0, 2)) }'
}

echo "Reading outputs of stack ${STACK_NAME} in ${REGION}..."
require_output "$STACK_NAME" "$REGION" "BedrockDocumentsBucketName"
DOCS_BUCKET="$OUTPUT_VALUE"
KB_IDS=()
DS_IDS=()
for kb in "${KB_NAMES[@]}"; do
    suffix=$(kb_output_suffix "$kb")
    require_output "$STACK_NAME" "$REGION" "BedrockKb${suffix}Id"
    KB_IDS+=("$OUTPUT_VALUE")
    require_output "$STACK_NAME" "$REGION" "BedrockKb${suffix}DataSourceId"
    DS_IDS+=("$OUTPUT_VALUE")
done
echo "Documents bucket: $DOCS_BUCKET"

if [ -z "$SOURCE_BUCKET" ]; then
    BASE_STACK="TAK-${ENVIRONMENT}-BaseInfra"
    echo "Getting the source bucket from stack ${BASE_STACK} in ${SOURCE_REGION}..."
    for key in S3TAKImagesArnOutput AppImagesBucketOutput; do
        if ! fetch_output "$BASE_STACK" "$SOURCE_REGION" "$key"; then
            echo "Error: could not read stack ${BASE_STACK} in ${SOURCE_REGION}. Use --source-bucket to name the source bucket."
            exit 1
        fi
        if [ -n "$OUTPUT_VALUE" ]; then
            SOURCE_BUCKET="${OUTPUT_VALUE#arn:aws:s3:::}"
            break
        fi
    done
    if [ -z "$SOURCE_BUCKET" ]; then
        echo "Error: stack ${BASE_STACK} has no source bucket output. Use --source-bucket to name the source bucket."
        exit 1
    fi
fi
echo "Source bucket: $SOURCE_BUCKET"
echo ""

if [ "$DRY_RUN" = true ]; then
    echo "Dry run, not copying and not starting ingestion. Would run:"
    for i in "${!KB_NAMES[@]}"; do
        kb="${KB_NAMES[$i]}"
        echo "  aws s3 sync s3://${SOURCE_BUCKET}/bedrock-kb/${kb}/ s3://${DOCS_BUCKET}/bedrock-kb/${kb}/ --source-region ${SOURCE_REGION} --region ${REGION}"
        echo "  aws bedrock-agent start-ingestion-job --region ${REGION} --knowledge-base-id ${KB_IDS[$i]} --data-source-id ${DS_IDS[$i]}"
    done
    exit 0
fi

# Copy all knowledge bases first, then start the ingestion jobs
for kb in "${KB_NAMES[@]}"; do
    echo "Syncing bedrock-kb/${kb}/ ..."
    aws s3 sync "s3://${SOURCE_BUCKET}/bedrock-kb/${kb}/" "s3://${DOCS_BUCKET}/bedrock-kb/${kb}/" \
        --source-region "$SOURCE_REGION" --region "$REGION"
done
echo ""
for i in "${!KB_NAMES[@]}"; do
    kb="${KB_NAMES[$i]}"
    echo "Starting ingestion for ${kb}..."
    JOB_ID=$(aws bedrock-agent start-ingestion-job \
        --region "$REGION" \
        --knowledge-base-id "${KB_IDS[$i]}" \
        --data-source-id "${DS_IDS[$i]}" \
        --query 'ingestionJob.ingestionJobId' \
        --output text)
    echo "  Ingestion job: $JOB_ID"
    echo "  Check the status with:"
    echo "    aws bedrock-agent get-ingestion-job --region ${REGION} --knowledge-base-id ${KB_IDS[$i]} --data-source-id ${DS_IDS[$i]} --ingestion-job-id ${JOB_ID} --query 'ingestionJob.status' --output text"
done
echo ""
echo "✓ Documents synced and ingestion started"
echo ""
echo "Next, create or update the agent:"
echo "  python3 ${SCRIPT_DIR}/bedrock/setup-bedrock-agent.py --environment ${ENVIRONMENT} --region ${REGION} --kb-name <name> --agent-name <agent name> --system-prompt-file <prompt file>"
