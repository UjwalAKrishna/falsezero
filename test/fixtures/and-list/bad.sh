#!/usr/bin/env bash
set -euo pipefail

# want and-list
npm run build && npm run deploy
echo "deployed"

if [ -d api ]; then
  # want and-list
  cd api && go test ./...
fi

for package in a b; do
  # want and-list
  ./scripts/build.sh "$package" && echo "built $package"
done

check() {
  # want and-list
  pytest -q && ruff check .
  echo "checked"
}
check

{
  # want and-list
  pushd parser > /dev/null && make generate && popd
}

# want and-list
make lint | tee lint.log && echo "lint passed"

# want and-list
echo "tests" && npm run test:unit && npm run test:e2e
echo "done"
