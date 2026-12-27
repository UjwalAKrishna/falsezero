#!/usr/bin/env bash
set -euo pipefail

# want curl-no-fail
curl -sSLo tool https://example.com/tool
chmod +x tool

# want curl-no-fail
curl -sL https://example.com/install.sh | bash

# want curl-no-fail
curl -X POST -d '{"text":"done"}' "$WEBHOOK_URL"

# want curl-no-fail
tag=$(curl -s https://api.example.com/releases/latest | jq -r .tag_name)

# want curl-no-fail
curl -sS https://example.com/key.asc | sudo tee /etc/apt/keyrings/example.asc > /dev/null

# want curl-no-fail
if curl -s https://example.com/health > /dev/null; then echo "healthy $tag"; fi

# want curl-no-fail
curl -s https://example.com/file -o file || exit 1

# want curl-no-fail
curl -sSL \
  --retry 3 \
  --output data.csv \
  https://example.com/data.csv
