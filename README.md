# TAK AI Infrastructure
<p align=center>Modern AWS CDK v2 infrastructure for the TAK-GPT chat bot, Bedrock agents and knowledge bases on Team Awareness Kit (TAK) deployments

> **Status: implemented, tested on Test only.** The bot service has run against the Test TAK Server (enrollment, group check, chat from CloudTAK). Nothing is deployed to Demo or Prod yet. The TAK-GPT bot RELAY still runs as a plugin inside TAK Server until cutover. SENTINEL is dropped and has no replacement, and the AgentCore agent is not part of this repository yet. See [Open points](docs/OPEN-POINTS.md).

## Overview

The [Team Awareness Kit (TAK)](https://tak.gov/solutions/emergency) provides Fire, Emergency Management, and First Responders an operationally agnostic tool for improved situational awareness and a common operating picture.

This repository deploys the AI layer for a complete TAK deployment. The TAK-GPT chat bot stops being a Java plugin inside TAK Server and becomes a separate service that connects to TAK Server as an ordinary client with its own certificate. The Bedrock resources it calls (knowledge bases, tool Lambdas, agent) live in the Bedrock region, which is Sydney for deployments in Auckland, because Auckland has no Bedrock Agents or Knowledge Bases.

It is specifically targeted at the deployment of [TAK.NZ](https://tak.nz) via a CI/CD pipeline. Nevertheless others interested in deploying a similar infrastructure can do so by adapting the configuration.

### Architecture Layers

This AI infrastructure requires the base infrastructure, authentication infrastructure and TAK
infrastructure layers, each deployed as a separate stack from its own repository.
For the full layer diagram and deployment order across all TAK.NZ repositories, see the
[TAK.NZ organization overview](https://github.com/TAK-NZ). That diagram is maintained in one place
so it stays current as layers are added.

## Quick Start

### Prerequisites
- [AWS Account](https://signin.aws.amazon.com/signup) with configured credentials
- Base infrastructure stack (`TAK-<n>-BaseInfra`) must be deployed first
- Authentication infrastructure stack (`TAK-<n>-AuthInfra`) must be deployed first
- TAK infrastructure stack (`TAK-<n>-TakInfra`) must be deployed first
- A valid bot configuration (`ai-infra/bots.yaml`) in the BaseInfra config bucket, see [Configuration](docs/CONFIG.md)
- An Authentik service account for each bot, created by the deploy-time provisioner or by hand, see [Provisioning](docs/PROVISIONING.md)
- For a Bedrock region that differs from the TAK region: a CDK-bootstrapped account in that region
- [Node.js](https://nodejs.org/) and npm installed
- **For CI/CD deployment:** See [AWS & GitHub Setup Guide](docs/AWS_GITHUB_SETUP.md) for AiInfra-specific GitHub Actions configuration

### Installation & Deployment

```bash
# 1. Install dependencies
npm install

# 2. Bootstrap CDK (first time only, also in the Bedrock region when it differs)
npx cdk bootstrap --profile your-aws-profile

# 3. Upload the bot configuration (validates first)
scripts/upload-config.sh Demo config/examples/demo.bots.yaml

# 4. Deploy the development environment
npm run deploy:dev

# 5. Deploy the production environment
npm run deploy:prod
```

For Test, with the TAK stack in one region and the Bedrock stack in Sydney, follow the [Test runbook](docs/RUNBOOK-TEST-BEDROCK.md).

## Infrastructure Resources

### Bot Stack (`TAK-<n>-AiInfra`, in the TAK region)
- **ECS Service** - One Fargate task (ARM64) that runs every enabled bot, stopped before the new task starts so two sessions never share a UID
- **Task Role** - Least privilege: the bot's own secrets, the config object, `InvokeAgentRuntime` on the configured AgentCore runtimes, logs and metrics
- **Security Group** - No ingress; egress limited to the TAK Server ports (8089, 8446, 8443), 443 and DNS
- **Secrets Manager** - One password secret and one certificate secret per bot, encrypted with the BaseInfra key
- **CloudWatch** - Log group, the `BotsNotReady` metric and alarm, and an SNS topic that the alarm notifies on alarm and on recovery (optional email subscription)
- **Authentik Provisioner (optional)** - Lambda-backed custom resource that creates the bot service accounts and adds them to their groups, off when unset

### Bedrock Stack (`TAK-<n>-AiInfraBedrock`, in the Bedrock region)
- **Knowledge Bases** - One per configured name, S3 Vectors storage with Titan embeddings
- **Documents Bucket and KMS Key** - The knowledge base documents, in the same region as the knowledge base
- **Action Lambdas** - GeoJSON query and NZTA road events, ArcGIS geocode and routing and the live broadcast feeds of CloudTAK, with the ArcGIS and CloudTAK secrets
- **Agent** - The RELAY agent runs in an AgentCore Runtime (`agent/`, a Strands agent), created by CDK when `bedrockStack.agentRuntime.enabled` is true ([migration record](docs/roadmap/AGENTCORE-MIGRATION.md)). Bedrock Agents Classic is retired

The Bedrock stack exists when `bedrock.region` differs from the TAK region, or is the same and `bedrockStack.allowSameRegion` is true. Demo's resources moved here from [tak-infra](https://github.com/TAK-NZ/tak-infra) on 2026-12-05 ([plan and log](docs/roadmap/DEMO-BEDROCK-MIGRATION.md)).

### CDK Utilities
- **Context Overrides** - Command-line parameter override system (`lib/utils/context-overrides.ts`)
- **Constants** - Centralized infrastructure constants (`lib/utils/constants.ts`)
- **Tag Helpers** - Standardized resource tagging utilities (`lib/utils/tag-helpers.ts`)
- **Validation** - Configuration validation at synth time (`lib/utils/validation.ts`)

## Why the bot is a separate service

The plugin is compiled into the TAK Server image. A prompt, tool or model change meant rebuilding that image and restarting the service, which drops every client. A bot fault shared a JVM with TAK Server, and the plugin could send to any group. The standalone bot connects with its own certificate and only has the groups it was given, so a bot deploy no longer touches TAK Server. See the [design](docs/DESIGN.md).

## Docker Image Strategy

This stack uses a **hybrid Docker image strategy** that supports both pre-built images from ECR and local Docker building.

- **Strategy**: See [Docker Image Strategy Guide](docs/DOCKER_IMAGE_STRATEGY.md) for details
- **CI/CD Mode**: Uses pre-built images for fast deployments
- **Development Mode**: Builds the `linux/arm64` image during the deploy

### Docker Images Used
1. **Bot service**: Built from `docker/ai-infra/Dockerfile` (Node.js, runs `node dist/src/main.js`)

### Usage Modes

**CI/CD Deployments (Fast)**:
```bash
npm run deploy:prod -- --context usePreBuiltImages=true
```

**Local Development (Flexible)**:
```bash
npm run deploy:dev -- --context usePreBuiltImages=false
```

## Bot Behaviour

| Topic | Behaviour |
|-------|-----------|
| **Enrollment** | Once, with the service account password on port 8446; the certificate is stored in Secrets Manager and renewed 60 days before it expires |
| **Chat** | Direct messages to the bot's callsign get delivered and read receipts at once, then the agent's answer as a DM |
| **Groups** | The bot answers only while it holds every configured group; otherwise it stays silent, reconnects with backoff and raises `BotsNotReady` |
| **Presence** | Broadcast every 8 seconds with the configured position, group colour, role and CoT type |
| **Markers** | The agent's `create_tak_map_marker` call returns control to the bot, which sends the marker to the requester |

See [Bot behaviour](docs/BOT.md) for the details.

## Available Environments

| Environment | Stack Names | Description | Bedrock Region |
|-------------|-------------|-------------|----------------|
| `dev-test` | `TAK-Demo-AiInfra` | Demo and Test; debug logging, ECS Exec on, resources destroyed with the stack | `ap-southeast-2` |
| `prod` | `TAK-Prod-AiInfra`, `TAK-Prod-AiInfraBedrock` | Production; resources retained | `ap-southeast-2` |

Demo runs in Sydney. Its workflow deploys the bot stack and the Bedrock stack in the same region, and the live agent uses the Bedrock stack. Test runs the TAK stack in `us-west-2` and the Bedrock stack in `ap-southeast-2`.

## Development Workflow

### NPM Scripts

```bash
# Development and Testing
npm run dev                    # Build and test
npm run test:watch             # Run tests in watch mode
npm run test:coverage          # Generate coverage report
npm run test:python            # Test the Lambdas and the agent scripts
npm run clean                  # Remove compiled output and cdk.out

# Environment-Specific Deployment
npm run deploy:dev             # Deploy to dev-test
npm run deploy:prod            # Deploy to production
npm run synth:dev              # Preview dev infrastructure
npm run synth:prod             # Preview prod infrastructure

# Infrastructure Management
npm run cdk:diff:dev           # Show what would change in dev
npm run cdk:diff:prod          # Show what would change in prod
npm run cdk:bootstrap          # Bootstrap CDK in account
```

The bot service has its own package in [`service/`](service) (`npm run lint`, `npm test`, `npm run build`, `npm run config:validate`).

### Configuration System

The project uses **AWS CDK context-based configuration** for consistent deployments:

- **All settings** stored in [`cdk.json`](cdk.json) under `context` section
- **Version controlled** - consistent deployments across team members
- **Runtime overrides** - use `--context` flag for one-off changes
- **Environment-specific** - separate configs for dev-test and production
- **Bots** - configured in `ai-infra/bots.yaml` in the BaseInfra config bucket, not in `cdk.json`

#### Configuration Override Examples

```bash
# Deploy with a pre-built image
npm run deploy:prod -- --context usePreBuiltImages=true

# Stop the bots without removing the stack
npm run deploy:dev -- --context desiredCount=0

# Point the bot stack at Bedrock resources in another region
npm run deploy:dev -- --context bedrockRegion=ap-southeast-2 \
  --context bedrockAgentRuntimeIds=relay_Demo-*

# Enable the Authentik provisioner (needs a token secret)
npm run deploy:dev -- --context provisionerEnabled=true \
  --context provisionerAuthentikTokenSecretArn=arn:aws:secretsmanager:...

# Deploy the Bedrock stack (only exists when bedrock.region differs from the TAK region); name the stack
npm run deploy:dev -- TAK-Demo-AiInfraBedrock --context bedrockStackEnabled=true
```

## 📚 Documentation

- **[🚀 Deployment Guide](docs/DEPLOYMENT_GUIDE.md)** - Deployment order, prerequisites, first run and roll-out
- **[🏗 Architecture Guide](docs/ARCHITECTURE.md)** - Stacks, data flow, regions, IAM and secrets
- **[⚡ Quick Reference](docs/QUICK_REFERENCE.md)** - Fast commands and the environment comparison
- **[⚙ Configuration Guide](docs/PARAMETERS.md)** - `cdk.json` settings and context overrides
- **[🤖 Bot Configuration](docs/CONFIG.md)** - The S3 `bots.yaml` file, validation and upload
- **[💬 Bot Behaviour](docs/BOT.md)** - Chat, agent calls, presence, limits and readiness
- **[🔑 Provisioning](docs/PROVISIONING.md)** - The deploy-time Authentik account provisioner
- **[🐳 Docker Image Strategy](docs/DOCKER_IMAGE_STRATEGY.md)** - Hybrid image strategy for fast CI/CD and flexible development
- **[🔧 AWS & GitHub Setup](docs/AWS_GITHUB_SETUP.md)** - GitHub Actions workflows, environments and variables
- **[🧪 Test Runbook](docs/RUNBOOK-TEST-BEDROCK.md)** - Step-by-step commands for Test with the Bedrock stack in Sydney
- **[📊 Model Benchmark](docs/TAK_GPT_MODEL_BENCHMARK.md)** - Claude model comparison for the RELAY agent and the harness in `scripts/bedrock/benchmark/`
- **[📋 Design](docs/DESIGN.md)** - Why the bot leaves TAK Server, the verified enrollment flow and the migration order
- **[❓ Open Points](docs/OPEN-POINTS.md)** - Decisions and what is unverified
- **[🛤 AgentCore Migration](docs/roadmap/AGENTCORE-MIGRATION.md)** - Bedrock Agents Classic to AgentCore: decisions, results and the retirement of Classic
- **Follow-ups in other repositories:** [auth-infra](docs/follow-ups/AUTH-INFRA-REQUIREMENTS.md), [TAKTeamManager](docs/follow-ups/TAKTEAMMANAGER-REQUIREMENTS.md), [tak-infra](docs/follow-ups/TAK-INFRA-REQUIREMENTS.md)

## Security Features

### Enterprise-Grade Security
- **🔑 KMS Encryption** - Bot secrets and the Bedrock documents, vectors and the ArcGIS and CloudTAK secrets are encrypted with customer-managed keys
- **🛡 Network Security** - The bot task has no ingress and no public IP; egress is limited to the TAK Server ports, HTTPS and DNS
- **🔒 IAM Policies** - Least-privilege roles; the bot reads only its own secrets and invokes only the agents and knowledge bases on the allow-list
- **📋 Certificate Identity** - Each bot has its own certificate and callsign; the server certificate is verified against the enrollment CA chain
- **🔐 No Authentik Write Credential in the Bot** - Only the deploy-time provisioner reads an Authentik token; the running bot holds its own password only
- **👥 Group Membership as Access Control** - The bot reaches and answers only the users it shares a group with

## Getting Help

### Common Issues
- **Base, Authentication and TAK Infrastructure** - Ensure these stacks are deployed first
- **Missing configuration** - The bot exits and the provisioner fails when `ai-infra/bots.yaml` is missing, so upload it before the first deploy
- **Bot is silent** - Check the `BotsNotReady` alarm and the log group `/aws/ecs/TAK-<n>-AiInfra-Bot`; the usual cause is a missing group membership, which can take up to about 4 minutes to reach TAK Server
- **TAKTeamManager removes the bot from its groups** - Add the prefix `svc-ai-` to `AUTHENTIK_SYNC_IGNORED_USERNAME_PREFIXES`, see [the requirement](docs/follow-ups/TAKTEAMMANAGER-REQUIREMENTS.md)
- **Stack Name Matching** - Ensure the `stackName` parameter matches your infrastructure deployments
- **Rolled-back first deploy** - A stack in `ROLLBACK_COMPLETE` must be deleted before the next deploy

### Support Resources
- **AWS CDK Documentation** - https://docs.aws.amazon.com/cdk/
- **Amazon Bedrock Documentation** - https://docs.aws.amazon.com/bedrock/
- **TAK-NZ Project** - https://github.com/TAK-NZ/
- **Issue Tracking** - Use GitHub Issues for bug reports and feature requests

## License

TAK.NZ is distributed under [AGPL-3.0-only](LICENSE)\
Copyright (C) 2025-2027 - Christian Elsen, Team Awareness Kit New Zealand (TAK.NZ)
