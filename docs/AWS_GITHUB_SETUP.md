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

### 5.1 What is blocked

`scripts/github/validate-changeset.sh` creates a CloudFormation change set for a stack and stops the deploy if
the change set **deletes any resource** (change action `Remove`). It runs for both stacks (`TAK-<name>-AiInfra` and
`TAK-<name>-AiInfraBedrock`) in Demo Deployment and in Production Deployment, before `cdk deploy`. Resource
replacements are not checked.

The change set is made from the template that the deploy step uses, with the same profile, stack name, context and
image tag. Removals of `AWS::Lambda::Version` are ignored: CDK names that resource after the function's properties,
so a new function image or code removes one Version and adds another. A Version is an immutable snapshot and
holds no data.

If CloudFormation cannot create the change set at all (for example an early validation error), the script
prints a warning and skips the check. CloudFormation then enforces its own constraints during the deploy.

### 5.2 Accepting a deliberate delete

A delete passes only when its CloudFormation logical ID is listed in `.github/accepted-deletes.txt`. The
failing step prints the logical IDs it blocked. Add them, with a comment, in the same pull request that
removes the resource, so a reviewer sees both. Keep the entry until the change has reached Production (the
next `v*` tag), because Demo and Production can see different deletes, then remove it in a later PR.

There is no override in the commit message or in a workflow input. For an emergency, deploy by hand with the
break-glass procedure instead of the pipeline.

## 6. GitHub Actions Workflows

### 6.1 Workflow Architecture

| Workflow | File | Purpose |
|----------|------|---------|
| Test CDK code | `cdk-test.yml` | Type check, CDK unit tests, bot service lint, tests and build, synth of the dev-test, Test and Prod layouts, Python tests and shellcheck; runs on pull requests, and is called by the deployment workflows |
| Build and Push Docker Images - Demo | `demo-build.yml` | Build the bot image for the demo account |
| Build and Push Docker Images - Production | `production-build.yml` | Build the bot image for the production account |
| Demo Deployment | `demo-deploy.yml` | Validate the change sets and deploy the Bedrock stack and the bot stack on the dev-test profile |
| Production Deployment | `production-deploy.yml` | Deploy the Bedrock stack, then the bot stack |
| Release | `release.yml` | Create a GitHub release for a version tag |
| Add issue to roadmap project | `add-to-project.yml` | Add new issues to the project board |

### 6.2 Demo Deployment Workflow (`demo-deploy.yml`)

**Triggers:**
- Push to `main` branch (documentation-only changes are ignored)
- Manual dispatch

**Jobs:**
1. **test**: Run the unit tests (`cdk-test.yml`)
2. **build-images**: Build the bot image (`demo-build.yml`)
3. **deploy-demo**: Synthesize both stacks, validate their change sets against the live Demo stacks, deploy the Bedrock stack, then the bot stack

Demo stays on the `dev-test` profile for the whole run. It is not switched to the prod profile and back. The prod profile is covered by the CDK unit tests, and by Production Deployment on a version tag. To try the prod profile on a live stack, deploy it by hand to Test.

Every CDK command uses one of two flag sets, defined once at the top of the workflow: `BEDROCK_CONTEXT` for `TAK-<DEMO_STACK_NAME>-AiInfraBedrock` and `BOT_CONTEXT` for the bot stack (which names the stack and sets `bedrockStackEnabled=false`), plus the image flags for the bot stack. The Bedrock stack lives in the Demo region (`bedrockStackAllowSameRegion=true`) and carries literals in `BEDROCK_CONTEXT`: the knowledge base suffix `demo` and the secret name `tak-arcgis-credentials-ai`, which were chosen to avoid a clash with the knowledge base and secret that tak-infra created in Demo until 2026-12-05. They stay literals on purpose, because an unset variable or a changed value would change the name and replace the resource. `BEDROCK_CONTEXT` also sets `agentRuntimeEnabled=true`, which adds the AgentCore Runtime of the RELAY agent. CDK builds its arm64 image during the deploy, so the `deploy-demo` job runs on `ubuntu-24.04-arm` (a native arm64 build, no emulation). The bot role gets `bedrockAgentRuntimeIds` from the `dev-test` block of `cdk.json` (`relay_Demo-*`), so it may invoke the runtime. The document sync stays manual: [roadmap/DEMO-BEDROCK-MIGRATION.md](roadmap/DEMO-BEDROCK-MIGRATION.md).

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
| `DEMO_ALARM_EMAIL` | Address subscribed to the SNS topic of the `BotsNotReady` alarm in the demo account | `demo-deploy.yml` (`--context alarmEmail`, in `BOT_CONTEXT`) |
| `PROD_ALARM_EMAIL` | The same for production. Not created yet | `production-deploy.yml` |
| `DEMO_TAK_TLS_SERVER_NAME` | Name checked against the TAK Server certificate when it differs from the service name. Demo: `takserver` (the certificate is issued to `takserver`, not to `ops.demo.tak.nz`) | `demo-deploy.yml` (`--context takServerTlsServerName`, in `BOT_CONTEXT`) |

An unset variable expands to an empty string, and an empty `alarmEmail` means "no subscription". Every deploy of the stack must pass the same address, because the subscription is part of the stack: a deploy without it removes the subscription, and the next one that has it creates a new one that must be confirmed again. The demo workflow passes it in the synth and in the deploy step. After the first deploy, AWS sends a confirmation message to the address.

The ECR repository is read from the BaseInfra stack outputs, so there are no other repository variables.

## 8. Composite Actions

Location: `.github/actions/setup-cdk/action.yml`. Same purpose and benefits as
[BaseInfra's composite action](https://github.com/TAK-NZ/base-infra/blob/main/docs/AWS_GITHUB_SETUP.md#8-composite-actions) -
consolidates checkout, Node.js setup, AWS credentials, and dependency installation into one step.

## 9. Verification

Test the AiInfra setup:

1. **Demo Deployment:** Push to `main` branch → Should build the image → Validate the change sets → Deploy the Bedrock stack and the demo bot stack
2. **Production Deployment:** Create a version tag (`v*`) → Should build the image → Deploy the Bedrock stack → Deploy the bot stack (after approval)

### 9.1 Deployment Flow

```
Push to main → Unit tests → Build image → Validate change sets
            → Deploy Bedrock stack → Deploy bot stack (dev-test profile)
Tag v* → Unit tests → Build image → Bootstrap regions → Validate change sets
       → Deploy Bedrock stack → Deploy bot stack (approval)
```

## 10. Troubleshooting

### 10.1 Common Workflow Issues

| Issue | Cause | Fix |
|-------|-------|-----|
| ECR repository ARN not found | BaseInfra stack name differs from `DEMO_STACK_NAME` or `PROD_STACK_NAME` | Check the variable against the BaseInfra stack name |
| Image build fails on `--platform` | buildx not set up | The workflows set up QEMU and buildx; run the build locally with `docker buildx` to reproduce |
| "Breaking changes detected" in Validate Change Set | The deploy would delete a resource | Review it. If it is intended, add the logical ID to `.github/accepted-deletes.txt` in a pull request |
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
