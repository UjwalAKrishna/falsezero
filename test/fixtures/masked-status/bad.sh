#!/usr/bin/env bash
set -euo pipefail

deploy() {
  # want masked-status
  local url=$(./scripts/deploy.sh)
  # want masked-status
  local tag=$(git describe --tags)
  # want masked-status
  if [ $? -ne 0 ]; then
    echo "no tag"
    exit 1
  fi
  echo "$url $tag"
}

# want masked-status
export TOKEN="$(aws ecr get-login-password)"
# want masked-status
echo "tag=$(gh release view --json tagName --jq .tagName)" >> "$GITHUB_OUTPUT"
# want masked-status
printf 'version=%s\n' "$(node -p "require('./package.json').version")" >> "$GITHUB_ENV"
deploy
