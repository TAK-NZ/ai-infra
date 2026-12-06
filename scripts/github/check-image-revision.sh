#!/bin/bash
# Fail when the bot image tag already exists but the bot code changed after it was pushed.
#
# The build workflows skip a build when the tag bot-<version>-r<imageRevision> exists. If service/ changes and
# neither the version nor bot.imageRevision is raised, the old image is deployed and the new code never runs
# (Demo ran an image from before the AgentCore client and rejected the new bots.yaml in a loop).
#
# Usage: check-image-revision.sh <ecr-repository-name> <image-tag> <profile>
#   profile      dev-test or prod: names the cdk.json key in the message
# Optional environment:
#   IMAGE_SOURCE_PATHS   What goes into the image. Default: "service docker/ai-infra"
# Needs the AWS credentials of the account of the repository and a full git history (fetch-depth: 0).
# Exit codes: 0 fine or no image yet, 1 the revision has to be raised, 2 the check could not run.
set -euo pipefail
if [ "$#" -ne 3 ]; then
  echo "Usage: $0 <ecr-repository-name> <image-tag> <profile>" >&2
  exit 2
fi
REPOSITORY=$1
TAG=$2
PROFILE=$3
read -r -a SOURCE_PATHS <<< "${IMAGE_SOURCE_PATHS:-service docker/ai-infra}"
if [ "$(git rev-parse --is-shallow-repository)" = "true" ]; then
  echo "ERROR: the clone is shallow, so the last change of ${SOURCE_PATHS[*]} cannot be found. Check out with fetch-depth: 0." >&2
  exit 2
fi
# An image that does not exist yet is built, so there is nothing to compare. Any other failure stops the check.
if ! DESCRIBE=$(aws ecr describe-images --repository-name "$REPOSITORY" --image-ids "imageTag=$TAG" \
  --query 'imageDetails[0].imagePushedAt' --output text 2>&1); then
  if [[ "$DESCRIBE" == *ImageNotFoundException* ]]; then
    echo "Image $TAG does not exist yet, so it will be built."
    exit 0
  fi
  echo "ERROR: could not read the image $TAG in $REPOSITORY: $DESCRIBE" >&2
  exit 2
fi
if ! PUSHED=$(date -u -d "$DESCRIBE" +%s 2>/dev/null); then
  echo "ERROR: unexpected push time of $TAG: $DESCRIBE" >&2
  exit 2
fi
LAST_COMMIT=$(git log -1 --format=%H -- "${SOURCE_PATHS[@]}")
if [ -z "$LAST_COMMIT" ]; then
  echo "No commit touches ${SOURCE_PATHS[*]}, so image $TAG is current."
  exit 0
fi
CHANGED=$(git log -1 --format=%ct "$LAST_COMMIT")
if [ "$CHANGED" -gt "$PUSHED" ]; then
  echo "ERROR: image $TAG was pushed at $(date -u -d "@$PUSHED" +%FT%TZ), but ${SOURCE_PATHS[*]} changed after that:" >&2
  git log -1 --format='  %h %cI %s' "$LAST_COMMIT" >&2
  echo "The build would skip the existing tag and the old image would be deployed." >&2
  echo "Raise context.$PROFILE.bot.imageRevision in cdk.json (or the version in service/package.json) and push again." >&2
  exit 1
fi
echo "Image $TAG (pushed $(date -u -d "@$PUSHED" +%FT%TZ)) is newer than the last change of ${SOURCE_PATHS[*]} ($(git log -1 --format=%h "$LAST_COMMIT"))."
