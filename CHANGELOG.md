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

#### Add the bot service scaffold
- :tada: Scaffold the CDK app in the `media-infra` shape: context profiles `dev-test` (Demo) and `prod`, context overrides, validation, standard tags, and CloudFormation imports from BaseInfra, TakInfra and AuthInfra. The stack imports the VPC, ECS cluster and KMS key and creates no AWS resources yet.
- :white_check_mark: Unit tests for imports, context overrides, tags, stack config and configuration validation
