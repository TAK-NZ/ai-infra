# CHANGELOG

## Emoji Cheatsheet
- :pencil2: doc updates
- :bug: when fixing a bug
- :rocket: when making general improvements
- :white_check_mark: when adding tests
- :arrow_up: when upgrading dependencies
- :tada: when adding new features

## Version History

### Pending Release

#### Add the bot service
- :tada: Scaffold the CDK app in the `media-infra` shape: context profiles `dev-test` (Demo) and `prod`, context overrides, validation, standard tags, and CloudFormation imports from BaseInfra, TakInfra and AuthInfra. The stack imports the VPC, ECS cluster, KMS key and config bucket from BaseInfra.
- :white_check_mark: Unit tests for imports, context overrides, tags, stack config and configuration validation
- :tada: Bot service stack: one ARM64 Fargate task (stop before start, circuit breaker, private subnets, no public IP) with a task role scoped to the config object, the bot password and certificate secrets, the BaseInfra key and the configured Bedrock agents and knowledge bases; a security group without ingress; a `BotsNotReady` alarm with an optional SNS action (`monitoring.alarmTopicArn`)
- :tada: Optional Authentik provisioner (`provisioner.enabled`, off when unset): a Lambda-backed custom resource that creates the bot service accounts, stores each password once in Secrets Manager and adds the accounts to their groups. It only adds, refuses accounts it did not create, and does nothing on delete
- :tada: GitHub workflows for tests, image build and deploy, adapted from `media-infra`
- :white_check_mark: Tests for the provisioner against a fake Authentik API and for the synthesized stack in Demo and Test style
- :tada: Bot config format in S3 (`ai-infra/bots.yaml`, legacy keys kept), seeds for Demo and Test converted from the legacy files, a validator (`config:validate`) and `scripts/upload-config.sh`
- :white_check_mark: Tests for the config schema, TAK client, bot runtime and agent client against fakes
- :pencil2: Architecture, bot, configuration, parameters, deployment, provisioning and open-point documents, and requirement documents for auth-infra, TAKTeamManager and tak-infra
- :pencil2: Not tested against a live TAK Server or Authentik; see `docs/OPEN-POINTS.md`
- :bug: The provisioner response to CloudFormation carries counts per bot, not group names, and drops to totals when it grows, so many bots or groups cannot exceed the 4096 byte limit
- :bug: The bot discards an issued certificate that cannot be read instead of reusing it on every retry
- :pencil2: Document the fixed ECS service name, the unverified Authentik group name decision, and the group lookup name in the auth-infra requirements
