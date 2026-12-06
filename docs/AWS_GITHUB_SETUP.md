# AWS GitHub Actions Setup for AiInfra

This guide covers setting up GitHub Actions for the AiInfra repository, building on the base infrastructure already configured in BaseInfra.

> **Status:** the workflows are written and parse correctly. They have not run yet. Expect to adjust them after the first run.

## Prerequisites

**⚠ Important:** Steps 1-2 from the [BaseInfra AWS GitHub Setup](https://github.com/TAK-NZ/base-infra/blob/main/docs/AWS_GITHUB_SETUP.md) must be completed first:
- Route 53 DNS setup
- GitHub OIDC Identity Provider and IAM roles

> **Note:** The organization variables and secrets configured in BaseInfra will be used for both environments.

**Required Infrastructure:** Ensure these stacks are deployed before AiInfra:
- BaseInfra (VPC, ECS, ECR, KMS, config bucket)
- AuthInfra (Authentik)
- TakInfra (TAK Server)

**Bedrock region:** the production deploy role must be allowed to deploy to the Bedrock region (`ap-southeast-2`) as well as the TAK region, because the Bedrock stack deploys there.

## 3. GitHub Environment Setup for AiInfra

### 3.1 Create Environments

In your AiInfra GitHub repository, go to **Settings → Environments** and create:

1. **`production`** environment
   - **Protection rules:**
     - Required reviewers: Add team leads
     - Wait timer: 5 minutes
     - Deployment branches and tags: Select "Selected branches and tags"
       - Add rule: "v*" (for version tags like v1.0.0)

2. **`demo`** environment
   - **Protection rules:**
     - Deployment branches and tags: Select "Selected branches and tags"
       - Add rule: "main"

## 4. Branch Protection Setup

**Configure branch protection for `main`** to ensure only tested code is deployed:

1. Go to **Settings → Branches → Add rule**
2. **Branch name pattern**: `main`
3. **Enable these protections:**
   - ☑ Require a pull request before merging
   - ☑ Require status checks to pass before merging
     - ☑ Require branches to be up to date before merging
     - ☑ Status checks: Select "Test CDK code" after first workflow run

## 5. Breaking Change Detection for AiInfra

### 5.1 AiInfra-Specific Breaking Changes

**Critical resources that trigger breaking change detection:**
- ECS service replacement (the service has a fixed name, so CloudFormation cannot replace it in place)
- Task definition replacement
- Security group replacement
- Secret replacement

### 5.2 Implementation

AiInfra uses the same breaking change detection system as other TAK layers:

1. **Stage 1 (PR Level)**: `scripts/github/check-breaking-changes.sh` analyses the CDK diff for the bot stack
2. **Stage 2 (Deploy Level)**: `scripts/github/validate-changeset.sh` validates the CloudFormation change set before deployment and lists resource replacements

### 5.3 Override Mechanism

See [BaseInfra's override mechanism](https://github.com/TAK-NZ/base-infra/blob/main/docs/AWS_GITHUB_SETUP.md#54-override-mechanism)
(`[force-deploy]` in the commit message) - identical here.

## 6. GitHub Actions Workflows

### 6.1 Workflow Architecture

| Workflow | File | Purpose |
|----------|------|---------|
| Test CDK code | `cdk-test.yml` | Type check, CDK unit tests, bot service lint, tests and build, breaking change check, synth of the dev-test, Test and Prod layouts, Python tests and shellcheck; runs on pull requests and `main` |
| Build and Push Docker Images - Demo | `demo-build.yml` | Build the bot image for the demo account |
| Build and Push Docker Images - Production | `production-build.yml` | Build the bot image for the production account |
| Demo Testing Pipeline | `demo-deploy.yml` | Deploy the bot stack with the prod profile, wait, revert to dev-test |
| Production Deployment | `production-deploy.yml` | Deploy the Bedrock stack, then the bot stack |
| Release | `release.yml` | Create a GitHub release for a version tag |
| Add issue to roadmap project | `add-to-project.yml` | Add new issues to the project board |

### 6.2 Demo Testing Workflow (`demo-deploy.yml`)

**Triggers:**
- Push to `main` branch (documentation-only changes are ignored)
- Manual dispatch

**Jobs:**
1. **test**: Run the unit tests (`cdk-test.yml`)
2. **build-images**: Build the bot image (`demo-build.yml`)
3. **validate-prod**: Synthesize the prod profile and validate the change set
4. **deploy-and-test**: Deploy the bot stack with the prod profile and the pre-built image, then wait for `DEMO_TEST_DURATION` seconds
5. **revert-to-dev-test**: Always revert to the dev-test configuration

The workflow also deploys `TAK-<DEMO_STACK_NAME>-AiInfraBedrock` before the bot stack, on the `dev-test` profile in every phase (the profiles differ in removal policy and bucket settings, so the stack is not switched for the test window). The change set check covers it too. It lives in the Demo region (`bedrockStackAllowSameRegion=true`) and carries literals in `BEDROCK_CONTEXT`: the knowledge base suffix `demo` and the secret name `tak-arcgis-credentials-ai`, which were chosen to avoid a clash with the knowledge base and secret that tak-infra created in Demo until 2026-12-05. They stay literals on purpose, because an unset variable or a changed value would change the name and replace the resource. `BEDROCK_CONTEXT` also sets `agentRuntimeEnabled=true`, which adds the AgentCore Runtime of the RELAY agent. CDK builds its arm64 image during the deploy, so the `deploy-and-test` job runs on `ubuntu-24.04-arm` (a native arm64 build, no emulation). The bot stack steps pass `bedrockAgentRuntimeIds` from the `dev-test` block of `cdk.json` (`relay_Demo-*`), so the bot role may invoke the runtime in every phase. Every synth and deploy of the bot stack still names the stack and sets `bedrockStackEnabled=false`. The document sync stays manual: [roadmap/DEMO-BEDROCK-MIGRATION.md](roadmap/DEMO-BEDROCK-MIGRATION.md).

The demo account must already hold a valid `ai-infra/bots.yaml`. The first merge to `main` deploys at once, so upload the config first.

### 6.3 Production Deployment Workflow (`production-deploy.yml`)

**Triggers:**
- Version tags (`v*`)
- Manual dispatch

**Jobs:**
1. **test**: Run the unit tests
2. **build-images**: Build the production bot image (`production-build.yml`)
3. **deploy-production**: Bootstrap CDK in the TAK and Bedrock regions if needed, validate the change set, deploy `TAK-<n>-AiInfraBedrock`, then deploy `TAK-<n>-AiInfra` with the pre-built image (requires approval)

The first tag creates the Bedrock stack with an empty `bedrock.agentRuntimeIds` list and no runtime. Enable the runtime (`bedrockStack.agentRuntime.enabled`; the deploy job then needs the arm64 runner of the Demo workflow), sync the documents with `scripts/sync-bedrock-documents.sh`, put `relay_<name>-*` in `bedrock.agentRuntimeIds` of `cdk.json` and the runtime ARN in `bots.yaml`, then deploy again. See the [Test runbook](RUNBOOK-TEST-BEDROCK.md).

### 6.4 Image Building Process

**Build Process:**
1. Checkout repository code
2. Find the BaseInfra artifacts repository from the `EcrArtifactsRepoArnOutput` stack output
3. Skip the build when the image tag already exists
4. Build `docker/ai-infra/Dockerfile` for `linux/arm64` with buildx and QEMU
5. Push the image to ECR
6. Deploy using the pre-built image

**Image Tags:**
- `bot-{version}-r{revision}` - `version` from `service/package.json`, `revision` from `bot.imageRevision` in `cdk.json`
- `bot-{version}-r{revision}-{timestamp}` - a forced rebuild (`force_rebuild` input)

## 7. Required Secrets and Variables

### 7.1 Organization Secrets and Variables

The core organization secrets (`DEMO_AWS_ACCOUNT_ID`, `DEMO_AWS_ROLE_ARN`, `DEMO_AWS_REGION`,
`PROD_AWS_ACCOUNT_ID`, `PROD_AWS_ROLE_ARN`, `PROD_AWS_REGION`) and variables (`DEMO_STACK_NAME`,
`PROD_STACK_NAME`, `DEMO_TEST_DURATION`) are configured once at the organization level in
[BaseInfra's setup guide](https://github.com/TAK-NZ/base-infra/blob/main/docs/AWS_GITHUB_SETUP.md#3-github-organization-setup-one-time-configuration)
and used by every layer, including this one.

### 7.2 Repository Secrets

| Secret | Description | Usage |
|--------|-------------|-------|
| `ADD_TO_PROJECT_PAT` | Personal access token for the project board | `add-to-project.yml` |

### 7.3 Repository Variables

| Variable | Description | Used by |
|----------|-------------|---------|
| `DEMO_ALARM_EMAIL` | Address subscribed to the SNS topic of the `BotsNotReady` alarm in the demo account | `demo-deploy.yml` (`--context alarmEmail`, also in the change set check) |
| `PROD_ALARM_EMAIL` | The same for production. Not created yet | `production-deploy.yml` |
| `DEMO_TAK_TLS_SERVER_NAME` | Name checked against the TAK Server certificate when it differs from the service name. Demo: `takserver` (the certificate is issued to `takserver`, not to `ops.demo.tak.nz`) | `demo-deploy.yml` (`--context takServerTlsServerName`, also in the change set check) |

An unset variable expands to an empty string, and an empty `alarmEmail` means "no subscription". Every deploy of the stack must pass the same address, because the subscription is part of the stack: a deploy without it removes the subscription, and the next one that has it creates a new one that must be confirmed again. The demo workflow deploys twice (prod profile, then dev-test), and both pass it. After the first deploy, AWS sends a confirmation message to the address.

The ECR repository is read from the BaseInfra stack outputs, so there are no other repository variables.

## 8. Composite Actions

Location: `.github/actions/setup-cdk/action.yml`. Same purpose and benefits as
[BaseInfra's composite action](https://github.com/TAK-NZ/base-infra/blob/main/docs/AWS_GITHUB_SETUP.md#8-composite-actions) -
consolidates checkout, Node.js setup, AWS credentials, and dependency installation into one step.

## 9. Verification

Test the AiInfra setup:

1. **Demo Testing:** Push to `main` branch → Should build the image → Deploy the demo bot stack → Wait → Revert
2. **Production Deployment:** Create a version tag (`v*`) → Should build the image → Deploy the Bedrock stack → Deploy the bot stack (after approval)

### 9.1 Deployment Flow

```
Push to main → Unit tests → Build image → Validate prod synth and change set
            → Deploy demo (prod profile) → Wait → Revert to dev-test

Tag v* → Unit tests → Build image → Bootstrap regions → Validate change set
       → Deploy Bedrock stack → Deploy bot stack (approval)
```

## 10. Troubleshooting

### 10.1 Common Workflow Issues

| Issue | Cause | Fix |
|-------|-------|-----|
| ECR repository ARN not found | BaseInfra stack name differs from `DEMO_STACK_NAME` or `PROD_STACK_NAME` | Check the variable against the BaseInfra stack name |
| Image build fails on `--platform` | buildx not set up | The workflows set up QEMU and buildx; run the build locally with `docker buildx` to reproduce |
| Change set shows a replacement | A change forces CloudFormation to replace the ECS service or a secret | Review it; use `[force-deploy]` only when intended |
| Stack in `ROLLBACK_COMPLETE` | A first deploy failed | Delete the stack, then deploy again |
| Deploy of two stacks fails with "specify which stacks" | `cdk deploy` without a stack name | The workflows pass the stack names; do the same locally |

### 10.2 AiInfra Specific Issues

| Issue | Cause | Fix |
|-------|-------|-----|
| First deploy rolls back | `ai-infra/bots.yaml` or the bot's `password/<account>` secret is missing | Upload the config and create the secret (or enable the provisioner), then redeploy |
| Task starts and exits | The bot config does not validate | Run `npm run config:validate` in `service/` against the file |
| `BotsNotReady` alarm | The bot lacks a group, or cannot reach TAK Server | See [Quick Reference](QUICK_REFERENCE.md#what-the-bot-log-says) |

### 10.3 Dependencies on Other TAK Layers

| Layer | What AiInfra imports |
|-------|----------------------|
| BaseInfra | `VpcId`, `VpcCidrIpv4`, `SubnetPrivateA/B`, `EcsClusterArn/Name`, `EcrArtifactsRepoArn`, `KmsKeyArn`, `S3EnvConfigArn` |
| TakInfra | `TakServiceName` (unless `takServer.hostOverride` is set) |
| AuthInfra | `AuthentikUrl`, and a token secret for the provisioner (only when it is enabled) |
