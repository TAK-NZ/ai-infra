# Docker Image Strategy

This document explains the hybrid Docker image strategy implemented in the AiInfra stack, which supports both pre-built images from ECR and local Docker building for maximum flexibility.

## Overview

The `usePreBuiltImages` setting selects where the bot service image comes from:

1. **`true`**: pull a pre-built image from the BaseInfra ECR artifacts repository (fast deployments)
2. **`false`**: build the image from `docker/ai-infra/Dockerfile` during `cdk deploy` and push it to the CDK asset repository (flexible local development)

Unlike some other layers, there is no automatic fallback. With `true` and no image under the tag, the ECS service cannot pull its image. The deploy then fails or rolls back. Check that the tag exists before deploying with `true`.

This provides the best of both worlds:
- **Fast CI/CD deployments** using pre-built images
- **Flexible local development** with on-demand building
- **One image for every bot**, because the bots are configured in S3 and not in the image

## Configuration

### Context Parameters

| Parameter | Description | Example |
|-----------|-------------|---------|
| `usePreBuiltImages` | Use the pre-built image (`true`) or build during the deploy (`false`) | `true` or `false` |
| `botImageTag` | Tag of the pre-built image | `bot-0.1.0-r1` |

The `cdk.json` keys are `usePreBuiltImages`, `bot.imageTag` and `bot.imageRevision`. See [Parameters](PARAMETERS.md).

**Note**: `botImageTag` is only read when `usePreBuiltImages` is `true`. Its default is `latest`, which the build workflows do not push. Pass the tag explicitly.

### Default Behavior

- **`dev-test` profile (Demo and Test)**: builds the image during the deploy (`usePreBuiltImages=false`)
- **`prod` profile**: uses the pre-built image (`usePreBuiltImages=true`)
- **Manual override**: either mode through the context parameters

## Usage Examples

### GitHub Actions (Pre-built Images)

```bash
npm run deploy:prod -- \
  --context usePreBuiltImages=true \
  --context botImageTag=bot-0.1.0-r1
```

### Local Development (Build on Demand)

```bash
# The dev-test default builds the image during the deploy
npm run deploy:dev

# Or explicitly disable pre-built images
npm run deploy:dev -- \
  --context usePreBuiltImages=false
```

The build targets `linux/arm64`, which is what the Fargate task runs. On an x86 machine the build runs under QEMU and takes several minutes. Docker with buildx and `qemu-user-static` must be available.

## Image Repositories

The stack uses ECR repositories from BaseInfra:

- **Bot service**: the BaseInfra artifacts repository (`EcrArtifactsRepoArn` export)
  - Tag: `bot-<version>-r<revision>`, where `<version>` is the version in `service/package.json` and `<revision>` is `bot.imageRevision` in `cdk.json`
  - A forced rebuild adds a timestamp: `bot-<version>-r<revision>-<timestamp>`
- **Repository Names**: dynamically read from the BaseInfra stack exports and outputs
- **Environment-specific images**: the demo and production build workflows push to their own accounts

To publish a new image without a package version change, raise `bot.imageRevision`. The build workflows skip a build when the tag already exists.

Raise `bot.imageRevision` (or the version in `service/package.json`) in every change that touches `service/` or `docker/ai-infra/`, when Demo or production should run it. The build workflows enforce this with `scripts/github/check-image-revision.sh`: when the tag exists, the script compares the push time of the image in ECR with the last commit that touched `service/` or `docker/ai-infra/`. If the commit is newer, the build fails and names the `cdk.json` key to raise. Without the check, the old image is deployed and the new code never runs. A missing tag passes, because it is built. The script needs the full git history, so the build jobs check out with `fetch-depth: 0`. Test builds the bot from source and is not affected.

## Dockerfile

`docker/ai-infra/Dockerfile` has two stages:

1. **Builder** (`node:24-alpine`, pinned to the build host platform): installs the bot service dependencies, compiles TypeScript and prunes development dependencies
2. **Runtime** (`node:24-alpine`, the target platform): copies `dist` and the production `node_modules`, runs as the `node` user and starts `node dist/src/main.js`

The bot has no native dependencies, so the builder stage never runs under emulation. The build context is the repository root, and the Dockerfile copies only `service/`.

## Benefits

### Performance
- **Fast deployments** with pre-built images
- **No Docker build** during the deploy in CI/CD
- **Image reuse** across deployments, because the tag stays the same when the code does

### Reliability
- **Consistent images** for a given tag
- **Easy rollbacks**: change the image tag without code changes
- **Independent lifecycle**: manage images separately from infrastructure

### Flexibility
- **Local development** builds on demand
- **Environment-specific** image tags
- **Hybrid approach** supports both workflows

## Troubleshooting

### Common Issues

**Image not found in ECR:**
```
CannotPullContainerError: ... not found
```
- Check that the tag exists: `aws ecr describe-images --repository-name <repository> --image-ids imageTag=<tag>`
- The build workflows have to run first, or push the image by hand
- Check that `botImageTag` is set, because the default `latest` is not pushed

**Build failures in local mode:**
```
Error: Docker build failed
```
- Ensure Docker is running locally
- On an x86 machine, ensure `qemu-user-static` is registered for `linux/arm64`
- Check the Dockerfile and that `service/` builds with `npm run build` in that directory

**The task starts and exits:**
- This is not an image problem. Check the log group for a configuration error. The bot exits when `ai-infra/bots.yaml` is missing or invalid.

### Debug Commands

```bash
# Test synthesis with pre-built images
npm run synth:dev -- \
  --context usePreBuiltImages=true \
  --context botImageTag=bot-0.1.0-r1

# Test synthesis with local building
npm run synth:dev -- \
  --context usePreBuiltImages=false

# List the bot images in the artifacts repository
aws ecr describe-images --repository-name <BaseInfra artifacts repository> \
  --query 'imageDetails[].imageTags[]' --output text | tr '\t' '\n' | grep '^bot-'
```
