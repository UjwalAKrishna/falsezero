#!/bin/bash
npm test
status=$?
echo "tests finished"
if [ $status -ne 0 ]; then exit 1; fi

npm run build
if [ $? -ne 0 ]; then
  echo "build failed"
  exit 1
fi

local_tag=$(git describe --tags)
if [ $? -ne 0 ]; then exit 1; fi

set -e
url=$(./scripts/deploy.sh)
export url
export NOW="$(date +%s)"
export ROOT=$(git rev-parse --show-toplevel)
export TAG=$(git describe --tags 2>/dev/null || echo none)
echo "time=$(date)" >> "$GITHUB_OUTPUT"
echo "Deployed $(gh release view --json tagName) $local_tag"
