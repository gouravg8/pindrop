#!/usr/bin/env bash
# Usage: scripts/release.sh 1.2.0 "What changed in this version"
# Creates an annotated tag (its message becomes the update notes users see) and pushes it.
set -euo pipefail
VERSION="${1:?usage: scripts/release.sh <version> \"notes\"}"
NOTES="${2:-Bug fixes and improvements}"
VERSION="${VERSION#v}"

if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "Commit your changes first." >&2
  exit 1
fi
git push origin HEAD
git tag -a "v$VERSION" -m "$NOTES"
git push origin "v$VERSION"
echo "Tag v$VERSION pushed. GitHub Actions is building the release."
