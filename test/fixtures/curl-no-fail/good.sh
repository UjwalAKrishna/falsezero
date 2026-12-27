#!/usr/bin/env bash
set -euo pipefail

curl -fsSLo tool https://example.com/tool
curl --fail-with-body -d @body.json https://example.com/api
curl -sSLf https://example.com/install.sh | bash

# The status code is read by the script.
code=$(curl -s -o /dev/null -w '%{http_code}' https://example.com)
[ "$code" = 200 ]

# tar and sha256sum fail on an error page.
curl -sL https://example.com/a.tar.gz | tar xz
curl -sLo b.tar.gz https://example.com/b.tar.gz
tar xzf b.tar.gz
curl -sLO https://example.com/c.bin
echo "$SUM  c.bin" | sha256sum -c

# grep and jq -e decide on the body.
curl -s https://example.com/health | grep -q ok
curl -s https://example.com/health | jq -e '.ok == true'
body=$(curl -s https://example.com/health)
if [[ "$body" != *ok* ]]; then exit 1; fi

# Waiting for a server, or checking that it is gone.
until curl -s http://localhost:8080; do sleep 1; done
if curl -s http://localhost:8080 > /dev/null; then echo up; fi
! curl -s http://localhost:8081

# The options cannot be known.
curl "${CURL_ARGS[@]}" https://example.com
curl $CURL_OPTS https://example.com

# Explicitly optional.
curl -s https://example.com/ping || true
echo "curl -s https://example.com"

token=$(curl -s https://example.com/token | jq -r .token)
if [ -z "$token" ] || [ "$token" = "null" ]; then exit 1; fi
