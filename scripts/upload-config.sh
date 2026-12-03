#!/bin/bash
# Upload the ai-infra bot configuration to S3
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(dirname "$SCRIPT_DIR")"

DRY_RUN=false
if [ "${1:-}" = "--dry-run" ]; then
    DRY_RUN=true
    shift
fi

ENVIRONMENT=${1:-}
CONFIG_FILE=${2:-}

if [ -z "$ENVIRONMENT" ] || [ -z "$CONFIG_FILE" ]; then
    echo "Usage: $0 [--dry-run] <environment> <config-file>"
    echo ""
    echo "Example:"
    echo "  $0 Demo config/examples/demo.bots.yaml"
    echo "  $0 --dry-run Prod bots.yaml"
    echo ""
    echo "Set AWS_PROFILE to choose the AWS account."
    exit 1
fi

if [ ! -f "$CONFIG_FILE" ]; then
    echo "Error: config file not found: $CONFIG_FILE"
    exit 1
fi

# Validate before any AWS call
echo "Validating $CONFIG_FILE..."
npm --prefix "$REPO_DIR/service" run --silent config:validate -- "$(realpath "$CONFIG_FILE")" \
    --secret-prefix "TAK-${ENVIRONMENT}-AiInfra/bots"

echo "Getting S3 bucket name from CloudFormation..."
# shellcheck disable=SC2016 # the backticks belong to the JMESPath literal
BUCKET_ARN=$(aws cloudformation describe-stacks \
    --stack-name "TAK-${ENVIRONMENT}-BaseInfra" \
    --query 'Stacks[0].Outputs[?OutputKey==`S3EnvConfigArnOutput`].OutputValue' \
    --output text)

if [ -z "$BUCKET_ARN" ] || [ "$BUCKET_ARN" = "None" ]; then
    echo "Error: Could not find S3 config bucket ARN from stack TAK-${ENVIRONMENT}-BaseInfra"
    exit 1
fi

BUCKET_NAME=${BUCKET_ARN#arn:aws:s3:::}
TARGET="s3://${BUCKET_NAME}/ai-infra/bots.yaml"
echo "Using S3 bucket: $BUCKET_NAME"
echo ""

if [ "$DRY_RUN" = true ]; then
    echo "Dry run, not uploading. Would run:"
    echo "  aws s3 cp $CONFIG_FILE $TARGET"
else
    echo "Uploading bot configuration..."
    aws s3 cp "$CONFIG_FILE" "$TARGET"
    echo ""
    echo "✓ Bot configuration uploaded successfully!"
fi

echo ""
echo "To apply the configuration, restart the bot ECS service:"
echo "  aws ecs update-service \\"
echo "    --cluster TAK-${ENVIRONMENT}-BaseInfra-EcsCluster \\"
echo "    --service TAK-${ENVIRONMENT}-AiInfra-Bot \\"
echo "    --force-new-deployment"
