# ⚡ Quick Reference

## **🚀 Fast Deployment Commands**

### **Standard Deployments**
```bash
# Development environment (Demo and Test, bot stack)
npm run deploy:dev

# Production environment (bot stack)
npm run deploy:prod

# Build the image during the deploy (the dev-test default)
npm run deploy:dev -- --context usePreBuiltImages=false
```

Production also has the Bedrock stack. With two stacks, name the stack to deploy:
```bash
npm run cdk deploy -- TAK-Prod-AiInfraBedrock --context envType=prod --context stackName=Prod
npm run cdk deploy -- TAK-Prod-AiInfra --context envType=prod --context stackName=Prod --context usePreBuiltImages=true
```

### **Preview & Diff**
```bash
# Preview infrastructure
npm run synth:dev
npm run synth:prod

# Show changes
npm run cdk:diff:dev
npm run cdk:diff:prod
```

---

## **⚙ Configuration Overrides**

### **Common Overrides**
```bash
# Use a pre-built image (faster deployment)
npm run deploy:prod -- --context usePreBuiltImages=true

# Stop the bots without removing the stack
npm run deploy:dev -- --context desiredCount=0

# Agent and knowledge base allow-lists, and their region
npm run deploy:dev -- --context bedrockRegion=ap-southeast-2 \
  --context bedrockAgentIds=AGENTID --context bedrockKnowledgeBaseIds=KBID

# Alarm notifications: the stack creates a topic; subscribe an email address to it
npm run deploy:dev -- --context alarmEmail=ops@example.org

# Or notify an existing topic instead
npm run deploy:dev -- --context alarmTopicArn=arn:aws:sns:...
```

### **Environment Switching**
```bash
# Deploy with a custom stack name
npx cdk deploy --context envType=dev-test --context stackName=Demo

# Connect to a TAK Server other than the TakInfra export
npm run deploy:dev -- --context takServerHostOverride=ops.test.tak.nz
```

### **Authentik Provisioner**
```bash
# Create the bot service accounts at deploy time
npm run deploy:dev -- --context provisionerEnabled=true \
  --context provisionerAuthentikTokenSecretArn=<secret arn>

# Run the provisioner again without other changes (re-adds removed memberships)
npm run deploy:dev -- --context provisionerEnabled=true \
  --context provisionerAuthentikTokenSecretArn=<secret arn> --context provisionerRevision=<new value>
```

---

## **🤖 Bot Configuration**

```bash
# Validate a config file (with the allow-list of a profile)
cd service && npm run config:validate -- ../config/examples/demo.bots.yaml --env-config ../cdk.json --profile dev-test

# Upload it to s3://<BaseInfra config bucket>/ai-infra/bots.yaml (validates first)
scripts/upload-config.sh Demo config/examples/demo.bots.yaml

# Apply a changed config
aws ecs update-service --cluster TAK-Demo-BaseInfra --service TAK-Demo-AiInfra-Bot --force-new-deployment
```

| File | Purpose |
|------|---------|
| `config/examples/demo.bots.yaml` | Demo seed (RELAY), enabled, with limits on |
| `config/examples/test.bots.yaml` | Test seed (RELAY with the Sydney agent), disabled |
| `config/examples/test.cdk-context.json` | Test allow-list for the validator (`--profile test`) and the values `scripts/deploy-test.sh` deploys with |
| `scripts/bedrock/benchmark/runtime_compare.py` | Classic against AgentCore on the eight criteria: `run`, `memory`, `cold`, `soak`, `judge`, `report`. See its README |
| `scripts/bedrock/check-runtime.py` | Ask the AgentCore runtime questions: `--runtime-arn <arn> [--repeat 3] [--session <id>] "question"`. Read-only |
| `scripts/deploy-test.sh` | Deploy the Test stacks: `[--dry-run \| --diff] bot\|bedrock\|all`. Refuses another account |

---

## **🔧 Environment Comparison**

| Feature | dev-test | prod |
|---------|----------|------|
| **Bot Stack** | `TAK-Demo-AiInfra` | `TAK-Prod-AiInfra` |
| **Bedrock Stack** | `TAK-Demo-AiInfraBedrock` (Test by hand, Demo by the workflow) | `TAK-Prod-AiInfraBedrock` |
| **Task Count** | 1 | 1 |
| **CPU/Memory** | 256/512 | 256/512 |
| **Logging** | `debug` | `info` |
| **ECS Exec** | Enabled | Disabled |
| **Removal Policy** | Destroy | Retain |
| **Pre-built Image** | No (built at deploy) | Yes |

---

## **🧠 Bedrock Commands**

### **Documents and Agent**
```bash
# Copy the knowledge base documents and start ingestion (dry run first)
scripts/sync-bedrock-documents.sh --dry-run Demo --kb nema-cdem --source-region us-west-2
scripts/sync-bedrock-documents.sh Demo --kb nema-cdem --source-region us-west-2

# Create or update the agent
python3 scripts/bedrock/setup-bedrock-agent.py --environment Demo --kb-name nema-cdem \
  --agent-name "NEMA CDEM Bot" --system-prompt-file agent/system_prompt.txt \
  --region ap-southeast-2

# Ask the agent a question through its live alias (the AWS CLI has no invoke-agent command)
python3 scripts/bedrock/check-agent.py --agent-id <agent id> --alias-id <alias id> \
  "What does the Group Controller do in CIMS?"
```

### **Ingestion Status**
```bash
aws bedrock-agent get-ingestion-job --region ap-southeast-2 --knowledge-base-id <kb id> \
  --data-source-id <data source id> --ingestion-job-id <job id> --query 'ingestionJob.status' --output text
```

---

## **🐳 Docker Image Commands**

### **Pre-built Images (Fast)**
```bash
# Check available images
aws ecr describe-images --repository-name <BaseInfra artifacts repository> \
  --query 'imageDetails[].imageTags[]' --output text | tr '\t' '\n' | grep '^bot-'

# Deploy with pre-built
npm run deploy:prod -- --context usePreBuiltImages=true
```

### **Local Building (Flexible)**
```bash
# Build during the deploy (linux/arm64; runs under QEMU on an x86 machine)
npm run deploy:dev -- --context usePreBuiltImages=false

# Build the image locally
docker buildx build --platform linux/arm64 -f docker/ai-infra/Dockerfile .
```

---

## **🛠 Troubleshooting Commands**

### **Stack Status**
```bash
# Check deployment status
aws cloudformation describe-stacks --stack-name TAK-Demo-AiInfra
aws cloudformation describe-stacks --stack-name TAK-Demo-AiInfraBedrock --region ap-southeast-2

# View stack events
aws cloudformation describe-stack-events --stack-name TAK-Demo-AiInfra

# A stack in ROLLBACK_COMPLETE must be deleted before the next deploy
aws cloudformation delete-stack --stack-name TAK-Demo-AiInfra
```

### **Service Health**
```bash
# Check the ECS service
aws ecs describe-services --cluster TAK-Demo-BaseInfra --services TAK-Demo-AiInfra-Bot

# View the bot log (debug level in dev-test)
aws logs tail /aws/ecs/TAK-Demo-AiInfra-Bot --follow

# Alarm state
aws cloudwatch describe-alarms --alarm-name-prefix TAK-Demo-AiInfra
```

### **What the Bot Log Says**

| Message | Meaning |
|---------|---------|
| `Bot is ready` | Connected and holding every configured group |
| `Bot is not in all of its groups` | TAK Server does not report the groups yet; allow about 4 minutes after a membership change |
| `Bot lost groups` | A membership was removed while connected (for example by TAKTeamManager) |
| `Chat received` | A direct message was accepted; the agent call follows |
| `Chat ignored: not addressed to the bot` | A chat was seen but was not a DM to this bot (debug level) |
| `Certificate enrollment failed` | Enrollment on port 8446 failed; it retries from 30 seconds up to 5 minutes |

### **Provisioner Log**
The provisioner Lambda's log group has a generated name without the `/aws/lambda/` prefix:
```bash
aws logs describe-log-groups --query "logGroups[?contains(logGroupName,'AiInfra-ProvisionerProvisioner')].logGroupName" --output text
```

---

## **📋 Prerequisites Checklist**

- ✅ BaseInfra, AuthInfra and TakInfra stacks of the same `stackName` deployed
- ✅ `ai-infra/bots.yaml` uploaded to the BaseInfra config bucket
- ✅ For a separate Bedrock region: the account is CDK-bootstrapped there
- ✅ Agent, alias and knowledge base IDs in `bedrock.agentIds` and `bedrock.knowledgeBaseIds`
- ✅ Bot account created by the provisioner (or by hand with its `password/<account>` secret)
- ✅ `svc-ai-` in TAKTeamManager's `AUTHENTIK_SYNC_IGNORED_USERNAME_PREFIXES`
