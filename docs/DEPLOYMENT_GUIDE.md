# Deployment guide

Nothing in this guide has been run against a live environment from this repository. Deployment is done by the GitHub workflows or by an operator; this document only states the order and prerequisites.

## Order

1. BaseInfra (VPC, cluster, KMS key, ECR, config bucket)
2. AuthInfra (Authentik, LDAP outpost)
3. TakInfra (TAK Server)
4. AiInfra (this repository)

## Prerequisites

| Item | Needed for |
|---|---|
| BaseInfra and TakInfra stacks of the same `stackName` | Imports |
| Bedrock agents and knowledge bases, their ids in `bedrock.agentIds` and `bedrock.knowledgeBaseIds` | IAM scope |
| Image `bot-<version>-r<imageRevision>` in the BaseInfra ECR repository | `usePreBuiltImages` true |
| For the provisioner: AuthInfra export `AuthentikAiInfraTokenArn` (or `provisionerAuthentikTokenSecretArn`) and `AuthentikUrl` | [PROVISIONING.md](PROVISIONING.md) |
| Groups in Authentik that match the `groups` of each bot | Membership |
| Pins in TAKTeamManager for bot accounts | [follow-up](follow-ups/TAKTEAMMANAGER-REQUIREMENTS.md) |

## Image build

The build workflows (`demo-build.yml`, `production-build.yml`) build `docker/ai-infra/Dockerfile` for `linux/arm64` with the repository root as context, and push it to the BaseInfra ECR repository. The tag comes from `service/package.json` and `bot.imageRevision`. The container runs `node dist/src/main.js`.

## First run in an environment

1. Check `cdk.json` (`stackName`, `bedrock.*`, `takServer.*` if needed).
2. Validate the config: `cd service && npm run config:validate -- ../config/examples/demo.bots.yaml --env-config ../cdk.json --profile dev-test`.
3. Deploy the stack. The seeds are all `enabled: false`, so no bot starts. The alarm stays quiet because zero enabled bots gives `BotsNotReady` 0.
4. Upload a config with one bot set to `enabled: true` and a callsign that differs from the plugin bot: `scripts/upload-config.sh <env> <file>`.
5. With the provisioner on, deploy again so it creates the account, the password secret and the memberships. Without it, create the account and the `password/<account>` secret by hand.
6. Restart the service (command printed by the upload script).
7. Watch the log group and `BotsNotReady`.

## Roll-out order

Demo first, then Test. Run the bot next to the plugin bot under a different callsign in each. Disable the plugin bot only after the bot service is confirmed working in that environment.

## Do not

- Put passwords, keys or tokens in `bots.yaml`.
- Deploy a config that names agents or knowledge bases outside the `bedrock` allow-list. Run the validator with `--env-config` before uploading; the upload script itself checks the schema and secret prefix only.
- Run two bots with the same callsign.
- Use IP allow-lists for access. The task has no ingress, and access to TAK Server is by certificate.
