#!/bin/bash
# CloudFormation change set validation for TAK-<name>-AiInfra and TAK-<name>-AiInfraBedrock
#
# Optional environment:
#   ENV_TYPE        CDK profile to synthesize. Default: prod (the bot stack in the Demo test window).
#                   Use dev-test for the Bedrock stack, which stays on that profile.
#   EXTRA_CONTEXT   Extra synth arguments, for example "--context bedrockStackAllowSameRegion=true"
#   ALARM_EMAIL, TAK_TLS_SERVER_NAME   Repository variables, part of the bot stack's deployment context
STACK_NAME=${1}
ENV_TYPE=${ENV_TYPE:-prod}
# TAK-<name>-AiInfra or TAK-<name>-AiInfraBedrock gives <name>
ENV_NAME=${STACK_NAME#TAK-}
ENV_NAME=${ENV_NAME%-AiInfraBedrock}
ENV_NAME=${ENV_NAME%-AiInfra}
CHANGE_SET_NAME="breaking-change-check-$(date +%s)"
echo "🔍 Creating CloudFormation change set for $STACK_NAME..."
# Check if stack exists
if ! aws cloudformation describe-stacks --stack-name "$STACK_NAME" >/dev/null 2>&1; then
  echo "✅ Stack does not exist - skipping change set validation for initial deployment"
  exit 0
fi
# Generate CDK template with same context as deployment
# ALARM_EMAIL (the repository variable) is part of the deployment context: without it the check would show the
# alarm subscription as removed.
# TAK_TLS_SERVER_NAME (DEMO_TAK_TLS_SERVER_NAME) is part of it for the same reason: it changes the bot's environment.
read -r -a EXTRA <<< "${EXTRA_CONTEXT:-}"
if [[ "$STACK_NAME" == *-AiInfraBedrock ]]; then
  npm run cdk synth -- "$STACK_NAME" --context envType="$ENV_TYPE" --context stackName="$ENV_NAME" "${EXTRA[@]}" > template.json
else
  npm run cdk synth -- "$STACK_NAME" --context envType="$ENV_TYPE" --context stackName="$ENV_NAME" --context bedrockStackEnabled=false --context alarmEmail="${ALARM_EMAIL:-}" --context takServerTlsServerName="${TAK_TLS_SERVER_NAME:-}" "${EXTRA[@]}" > template.json
fi
# Create change set
aws cloudformation create-change-set \
  --stack-name "$STACK_NAME" \
  --change-set-name "$CHANGE_SET_NAME" \
  --template-body file://template.json \
  --capabilities CAPABILITY_IAM CAPABILITY_NAMED_IAM

# Wait for change set creation
aws cloudformation wait change-set-create-complete \
  --stack-name "$STACK_NAME" \
  --change-set-name "$CHANGE_SET_NAME"

# Analyze change set for resource replacements
# shellcheck disable=SC2016 # the backticks belong to the JMESPath literal
REPLACEMENTS=$(aws cloudformation describe-change-set \
  --stack-name "$STACK_NAME" \
  --change-set-name "$CHANGE_SET_NAME" \
  --query 'Changes[?ResourceChange.Replacement==`True`].ResourceChange.LogicalResourceId' \
  --output text)

# Clean up change set
aws cloudformation delete-change-set \
  --stack-name "$STACK_NAME" \
  --change-set-name "$CHANGE_SET_NAME"

if [ -n "$REPLACEMENTS" ]; then
  echo "❌ Resource replacements detected:"
  echo "$REPLACEMENTS"
  echo "💡 Use '[force-deploy]' in commit message to override"
  exit 1
else
  echo "✅ No resource replacements detected"
fi