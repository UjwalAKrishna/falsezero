#!/usr/bin/env bash
set -euo pipefail

# want jq-null
if jq '.ready == true' status.json > /dev/null; then echo ready; fi

# want jq-null
jq '.items | length > 0' list.json && echo "has items"

# want jq-null
if jq .token response.json > /dev/null 2>&1; then echo "has a token"; fi

# want jq-null
version=$(jq -r .version package.json)
if [ -z "$version" ]; then
  echo "no version" >&2
  exit 1
fi

# want jq-null
export URL="$(cat response.json | jq -r '.data.url')"
[[ -n "${URL}" ]] || exit 1

# want jq-null
if [ -z "$(jq -r '.assets[0].id' release.json)" ]; then exit 1; fi
