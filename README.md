# AI Infrastructure

<p align='center'>AI features for TAK.NZ: chat bot, agents, knowledge bases and tools</p>

> **Status: bot service implemented, not yet tested against a live TAK Server or
> Authentik.** This repository contains the standalone bot service, its S3
> configuration, the Authentik account provisioner and the stack (migration
> steps 1 and 3 of the [design](docs/DESIGN.md)). It also contains the
> `AiInfraBedrock` stack (knowledge bases, documents bucket, action Lambdas),
> the agent setup script and the documents sync script, built for Test and
> Prod and not deployed anywhere. Demo keeps its Bedrock resources in
> [tak-infra](https://github.com/TAK-NZ/tak-infra). The TAK-GPT bots (RELAY,
> SENTINEL) still run as a plugin inside TAK Server until cutover. The
> AgentCore agent is not part of this repository yet.
> See [open points](docs/OPEN-POINTS.md).

## Overview

This repository deploys the AI layer of a TAK.NZ stack:

- the TAK-GPT chat bot, a separate service that connects to TAK Server as a normal
  client with its own certificate
- the Bedrock stack: knowledge bases (Amazon S3 Vectors), a documents bucket and
  the tool Lambdas the agent calls, in the Bedrock region (Sydney)
- scripts that create the Bedrock agent (a later step moves it to AgentCore with
  the Strands SDK)
- enrollment of the bot against TAK Server and Authentik

It is targeted at the deployment of [TAK.NZ](https://tak.nz) via a CI/CD pipeline.

## Documents

- [Design](docs/DESIGN.md): why the bot leaves TAK Server, architecture, the
  verified enrollment flow, open items and migration order
- [Architecture](docs/ARCHITECTURE.md): stack, data flow, Regions, IAM, secrets, metrics
- [Bot behaviour](docs/BOT.md): chat, agent calls, presence, limits, readiness
- [Configuration](docs/CONFIG.md): the S3 `bots.yaml` file, validation and upload
- [Parameters](docs/PARAMETERS.md): `cdk.json` and context settings
- [Deployment guide](docs/DEPLOYMENT_GUIDE.md): order, prerequisites, first run, roll-out
- [Provisioning](docs/PROVISIONING.md): the deploy-time Authentik account provisioner
- [Test runbook for the Bedrock stack](docs/RUNBOOK-TEST-BEDROCK.md): commands for Test, Prod notes and the Demo migration
- [Open points](docs/OPEN-POINTS.md): decisions and what is unverified
- Follow-up requirements for other repositories:
  [auth-infra](docs/follow-ups/AUTH-INFRA-REQUIREMENTS.md),
  [TAKTeamManager](docs/follow-ups/TAKTEAMMANAGER-REQUIREMENTS.md),
  [tak-infra](docs/follow-ups/TAK-INFRA-REQUIREMENTS.md)
- [AgentCore migration plan](docs/roadmap/AGENTCORE-MIGRATION.md): Bedrock Agents
  Classic to AgentCore (moved here from tak-infra)

## Layers

Each stack is deployed from its own repository. For the layer diagram and
deployment order see the [TAK.NZ organization overview](https://github.com/TAK-NZ).
This layer needs the base, auth and TAK infrastructure layers.

## License

AGPL-3.0, see [LICENSE](LICENSE).
