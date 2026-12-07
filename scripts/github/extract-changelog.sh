#!/bin/bash
# Print the body of one version section of CHANGELOG.md: the lines under the heading "### <tag>" up to the next
# "### " heading, without the heading itself and without blank lines at the start and the end.
#
# The release workflow uses it for the release notes. The awk range it replaced (`/### v1.0.3/,/### [v0-9]/`) ended on
# the heading line itself, because that line matches both patterns, so the notes were always empty.
#
# Usage: extract-changelog.sh <tag> [changelog-file]     (default file: CHANGELOG.md)
# The heading is "### <tag>" followed by the end of the line or a space, so v1.0.3 does not find v1.0.30.
# Exit codes: 0 the section was printed, 1 there is no such section or it is empty, 2 the arguments or the file are wrong.
set -euo pipefail
if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo "Usage: $0 <tag> [changelog-file]" >&2
  exit 2
fi
TAG=$1
FILE=${2:-CHANGELOG.md}
if [ ! -f "$FILE" ]; then
  echo "No such file: $FILE" >&2
  exit 2
fi
NOTES=$(awk -v tag="$TAG" '
  BEGIN { heading = "### " tag }
  /^### / {
    if (found) exit
    rest = substr($0, length(heading) + 1)
    if (index($0, heading) == 1 && (rest == "" || substr(rest, 1, 1) == " ")) { found = 1 }
    next
  }
  found { print }
' "$FILE")
# Trim blank lines at the start and the end
NOTES=$(printf '%s\n' "$NOTES" | awk 'NF { started = 1 } started { lines[++n] = $0 } END { while (n > 0 && lines[n] ~ /^[[:space:]]*$/) n--; for (i = 1; i <= n; i++) print lines[i] }')
if [ -z "$NOTES" ]; then
  exit 1
fi
printf '%s\n' "$NOTES"
