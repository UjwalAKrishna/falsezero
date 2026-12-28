#!/usr/bin/env bash
set -euo pipefail

# Questions, not work.
[ -f .env ] && source .env
grep -q experimental flags.txt && npm run build
command -v nproc > /dev/null && jobs=$(nproc)
npm run lint && clean=1
./scripts/changed.sh && echo "changed=true" >> "$GITHUB_OUTPUT"
./scripts/probe.sh && { ready=1; }
pytest -q --lf && :
npm run ping 2> /dev/null && echo "up"
gh release view v1 && gh release delete v1

# Preparation: what comes next fails without it.
apt-get update && apt-get install -y ninja-build
npm ci && npx playwright install
curl -fsSLo tool.tgz https://example.com/tool.tgz && tar -xzf tool.tgz
mkdir out && cd out && make

# The failure is handled, or read.
npm test && npm run deploy || exit 1
npm test && npm run deploy
if [ $? -ne 0 ]; then exit 1; fi

# set -e sees the end of a subshell and of a function call.
(cd api && npm test)
check() {
  npm test && npm run lint
}
check

# Inside a condition set -e is off for everything.
if npm run build && npm test; then echo "ok"; fi
while npm run build && npm test; do sleep 1; done
{ npm run build && npm test; echo "ran"; } || exit 1

run_all() { return 0; }
run_all && echo "all"

set +e
npm run build && npm test
set -e

# The last command: its status is that of the script, also at the end of a block.
if [ -d web ]; then
  case "$1" in
    web) npm run build && npm test ;;
  esac
fi
