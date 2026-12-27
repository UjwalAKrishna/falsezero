#!/usr/bin/env bash
set -euo pipefail

version=$(jq -r .version package.json)
if [ -z "$version" ]; then
  echo "package.json has no version" >&2
  exit 1
fi
echo "Releasing $version"
