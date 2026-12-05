# 🚀 TAK AI Infrastructure - Deployment Guide

Deployment is done by the GitHub workflows ([AWS & GitHub Setup](AWS_GITHUB_SETUP.md)) or by an operator. The bot stack and the Bedrock stack have been deployed by hand on Test; the workflows have not run yet.

## **Quick Start (Recommended)**

### **Prerequisites**
- Base, authentication and TAK infrastructure stacks of the same `stackName`
- A valid `ai-infra/bots.yaml` in the BaseInfra config bucket
- CDK bootstrapped in the account and, for a separate Bedrock region, in that region

### **One-Command Deployment**
```bash
# Install dependencies
npm install

# Deploy the development environment (bot stack)
npm run deploy:dev

# Deploy the production environment (bot stack)
npm run deploy:prod
```
With the Bedrock stack, name the stack to deploy. The Test commands are in [RUNBOOK-TEST-BEDROCK.md](RUNBOOK-TEST-BEDROCK.md).

---

## **📋 Environment Configurations**

| Setting | dev-test (Demo, Test) | prod |
|---------|-----------------------|------|
| **Bot stack** | `TAK-Demo-AiInfra` | `TAK-Prod-AiInfra` |
| **Bedrock stack** | `TAK-Demo-AiInfraBedrock`: by hand on Test (`bedrockStackEnabled`), by the workflow on Demo (`bedrockStackAllowSameRegion`) | `TAK-Prod-AiInfraBedrock` |
| **Image** | Built during the deploy | Pre-built, from the build workflow |
| **Bedrock region** | `ap-southeast-2` | `ap-southeast-2` |
| **Resources on delete** | Destroyed | Retained |

See [Parameters](PARAMETERS.md) for every setting.

---

## **🧭 Deployment Order**

1. BaseInfra (VPC, cluster, KMS key, ECR, config bucket)
2. AuthInfra (Authentik, LDAP outpost)
3. TakInfra (TAK Server)
4. AiInfraBedrock (this repository), only when `bedrock.region` differs from the TAK region
5. Documents sync: `scripts/sync-bedrock-documents.sh`
6. Agent script: `scripts/bedrock/setup-bedrock-agent.py`
7. Agent and knowledge base ids into `cdk.json` (`bedrock.agentIds`, `bedrock.knowledgeBaseIds`) and `bots.yaml` (`agentId`, `agentAliasId`, `knowledgeBaseId`)
8. AiInfra (this repository)
The Test commands are in [RUNBOOK-TEST-BEDROCK.md](RUNBOOK-TEST-BEDROCK.md). With the Bedrock stack enabled, `cdk deploy` needs the stack name. Nothing in a workflow runs the sync script or the agent script.

---

## **📦 Prerequisites**

| Item | Needed for |
|---|---|
| BaseInfra and TakInfra stacks of the same `stackName` | Imports |
| Bedrock agents and knowledge bases, their ids in `bedrock.agentIds` and `bedrock.knowledgeBaseIds`. Created by the Bedrock stack and the agent script, or by `tak-infra` in Demo | IAM scope |
| CDK bootstrap in the Bedrock region | The Bedrock stack |
| Image `bot-<version>-r<imageRevision>` in the BaseInfra ECR repository | `usePreBuiltImages` true |
| For the provisioner: AuthInfra export `AuthentikUrl` (exists) and a token secret: the export `AuthentikAiInfraTokenArn` (AuthInfra with the blueprint `tak-aiinfra-setup.yaml`) or `provisionerAuthentikTokenSecretArn` | [PROVISIONING.md](PROVISIONING.md) |
| Groups in Authentik named `tak_<group>` for each `groups` entry of a bot (the prefix is `provisioner.groupPrefix`) | Membership |
| A valid `ai-infra/bots.yaml` in the BaseInfra config bucket before the first deploy | The bot exits and the provisioner fails when the object is missing |
| `svc-ai-` in TAKTeamManager's `AUTHENTIK_SYNC_IGNORED_USERNAME_PREFIXES`, so its sweep keeps the bot in its groups | [follow-up](follow-ups/TAKTEAMMANAGER-REQUIREMENTS.md) |

---

## **🐳 Image Build**

The build workflows (`demo-build.yml`, `production-build.yml`) build `docker/ai-infra/Dockerfile` for `linux/arm64` with the repository root as context, and push it to the BaseInfra ECR repository. The tag comes from `service/package.json` and `bot.imageRevision`. The container runs `node dist/src/main.js`.

---

## **🏁 First Run in an Environment**

1. Check `cdk.json` (`stackName`, `bedrock.*`, `takServer.*` if needed).
2. Validate the config: `cd service && npm run config:validate -- ../config/examples/demo.bots.yaml --env-config ../cdk.json --profile dev-test`.
3. Upload the config before the first deploy: `scripts/upload-config.sh <env> config/examples/<env>.bots.yaml`. The bot exits with an error and the provisioner fails when `ai-infra/bots.yaml` is missing, so a first create without the file does not stabilize and rolls back. This needs the BaseInfra stack (step 1 of the order above) and `npm ci` in `service/`.
4. Deploy the stack. The seeds are all `enabled: false`, so no bot starts. The alarm stays quiet because zero enabled bots gives `BotsNotReady` 0.
5. Upload a config with one bot set to `enabled: true` and a callsign that differs from the plugin bot: `scripts/upload-config.sh <env> <file>`.
6. With the provisioner on, deploy again so it creates the account, the password secret and the memberships. Without it, create the account and the `password/<account>` secret by hand.
7. Restart the service (command printed by the upload script).
8. Watch the log group and `BotsNotReady`.

---

## **🤖 Automatic Deploys**
`demo-deploy.yml` deploys on every push to `main` with `--require-approval never`, as in `media-infra`. Check the first merge to `main`: it deploys Demo at once, so the config upload (step 3) has to be done first.
## **🏷 Production Tag Flow**
`production-deploy.yml` bootstraps the Bedrock region if needed, deploys `TAK-<PROD_STACK_NAME>-AiInfraBedrock`, then the bot stack by name. The first tag creates the Bedrock stack while the agent id lists in `cdk.json` are empty. After that tag, run the sync and agent scripts by hand, add the ids to `cdk.json` and `bots.yaml`, and tag again. Not run yet.
## **🧪 Demo**
The Demo workflow deploys `TAK-Demo-AiInfraBedrock` in the Demo region next to the Bedrock resources that `tak-infra` still creates. Nothing reads the new stack until the cutover: the knowledge base is empty, the agent and the bot allow-list still point at the `tak-infra` ones. The cutover is manual and described in [roadmap/DEMO-BEDROCK-MIGRATION.md](roadmap/DEMO-BEDROCK-MIGRATION.md).
## **🗺 Roll-out Order**

Demo first, then Test. Run the bot next to the plugin bot under a different callsign in each. Disable the plugin bot only after the bot service is confirmed working in that environment.

---

## **⛔ Do Not**

- Put passwords, keys or tokens in `bots.yaml`.
- Deploy a config that names agents or knowledge bases outside the `bedrock` allow-list. Run the validator with `--env-config` before uploading; the upload script itself checks the schema and secret prefix only.
- Run two bots with the same callsign.
- Use IP allow-lists for access. The task has no ingress, and access to TAK Server is by certificate.
