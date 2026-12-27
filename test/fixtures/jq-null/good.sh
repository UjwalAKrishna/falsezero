#!/usr/bin/env bash
set -euo pipefail

if jq -e '.ready == true' status.json > /dev/null; then echo ready; fi
if jq --exit-status .token response.json > /dev/null; then echo token; fi
jq -re '.a == 1' x.json && echo yes

# Is it valid JSON at all?
if jq . config.json > /dev/null; then echo valid; fi
if jq empty config.json; then echo valid; fi

# An edit, not a question.
jq '.version = "2"' package.json > tmp.json && mv tmp.json package.json

version=$(jq -r '.version // empty' package.json)
if [ -z "$version" ]; then exit 1; fi

name=$(jq -r .name package.json)
if [ -z "$name" ] || [ "$name" = "null" ]; then exit 1; fi

# Prints nothing when there is no match.
id=$(jq -r '.[] | select(.name == "x") | .id' list.json)
if [ -z "$id" ]; then exit 1; fi

# Never tested for being empty.
license=$(jq -r .license package.json)
echo "$license"
