<img src="assets/logo.svg" alt="" width="256">

# falsezero

Finds the commands in your GitHub Actions workflows and shell scripts that can fail while the step still exits 0.

[![CI](https://img.shields.io/github/actions/workflow/status/UjwalAKrishna/falsezero/ci.yml?branch=main&label=CI)](https://github.com/UjwalAKrishna/falsezero/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/falsezero)](https://www.npmjs.com/package/falsezero)
[![licence: MIT](https://img.shields.io/badge/licence-MIT-green)](LICENSE)

```sh
npx falsezero
```

[![falsezero reporting lost exit codes in a sample workflow](assets/demo.gif)](assets/demo.mp4)

Social preview image: [assets/og-preview.png](assets/og-preview.png)

Website with an interactive replay: <https://falsezero.pages.dev>

## Quickstart

Needs Node.js 22 or later. In the root of a repository:

```sh
npx falsezero
```

It reads `.github/workflows/*.yml`, `action.yml` files and `*.sh` / `*.bash` scripts, parses them and never runs them. To try it on the sample project in this repository:

```sh
git clone https://github.com/UjwalAKrishna/falsezero.git
cd falsezero
npm ci
npm run build
node dist/cli.js examples/leaky
```

```text
examples/leaky/.github/workflows/ci.yml:9  error  pipefail  test / Unit tests
    run: npm test --silent | tee test.log
    "npm test --silent" is piped into tee without pipefail: if it fails, the pipeline still has
    the exit status of tee. Add "set -o pipefail", or "shell: bash" to a workflow step.
...
4 errors, 1 warning in 5 scripts from 2 files
```

## Rules

Errors are statuses lost by accident. Warnings are statuses given up on purpose in the text of the script, plus `and-list`, which is right less often than the errors. Warnings fail the run only with `--strict`.

### curl-no-fail

Error. `curl` exits 0 on a 404 or 500 unless `--fail` or `--fail-with-body` is given, so the error page is saved, piped on or ignored.

```sh
curl -sSLo tool https://example.com/tool      # reported
curl -fsSLo tool https://example.com/tool     # fine
```

Not reported: calls that read the status (`-w`, `-I`, `-i`, `-D`), downloads that a later command verifies (`tar`, `sha256sum`, `gpg` and so on), bodies checked by `grep`, `jq -e` or a later test, wait loops, calls with options in a variable, and `|| true`.

### jq-null

Error. `jq` exits 0 when the answer is `false` or `null`, and prints the word `null` for a missing key.

```sh
if jq '.ready == true' status.json; then      # reported: always true
version=$(jq -r .version package.json)        # reported, because of the next line
if [ -z "$version" ]; then exit 1; fi         # "null" is not empty
```

Fix: `jq -e`, or `.version // empty`. Not reported: `jq .` and `jq empty` as a syntax check, edits written to a file, filters that print nothing when there is no match, and scripts that compare with `null`.

### pipefail

Error. Without `pipefail` a pipeline has the status of its last command. A workflow step without `shell` runs `bash -e`, without `pipefail`; `shell: bash` turns it on.

```yaml
- run: npm test | tee test.log                # reported
- run: npm test | tee test.log                # fine
  shell: bash
```

Reported when a test, lint, build or download command is piped into a filter (`tee`, `sed`, `sort`, `jq` and others) or a download into `sh`. Not reported: harmless sources such as `echo` and `cat`, pipelines that end in `grep`, scripts that read `PIPESTATUS`, and logs that a later command examines.

`curl ... | sh` is also left alone when a later line of the same step cannot work without the tool, as in `curl -sfL https://get.k3s.io | sh -` followed by `sudo k3s kubectl get nodes`. The tool must be named in the URL, the later command must be unconditional, and tools that GitHub's runners already have, such as `kubectl` or `rustup`, do not count: an old version there would hide the failed download. On a self-hosted runner that already has the tool, this can miss a real problem.

### masked-status

Error. The failure of a command inside `$( )` is replaced by the success of the command around it, or `$?` is read one command too late.

```sh
export TOKEN=$(aws ecr get-login-password)                 # reported
echo "tag=$(gh release view --json tagName)" >> "$GITHUB_OUTPUT"   # reported
npm test; echo done; if [ $? -ne 0 ]; then exit 1; fi      # reported
```

Only commands that fail in practice count (tests, builds, `curl -f`, `gh`, cloud CLIs, scripts), not `date` or `pwd`.

### and-list

Warning. `set -e`, which GitHub turns on for every `run` step, does not act on a command that `&&` follows. When it fails, the rest of the list is skipped and the script goes on.

```sh
npm run build && npm run deploy               # reported: a failed build skips the deploy
echo "released"                               # and the step ends here with exit code 0

cd api && npm test                            # reported: no directory, no tests, no error
echo "tested"
```

Fix: put the commands on separate lines. Only tests, builds, scripts and uploads count, and `cd` before one of them.

Not reported: a list that ends the script, a subshell or a function, where its status still counts; lists with `||`; questions such as `grep -q x file && y=1` or `check.sh && exit 0`; and `npm ci && ...`, `apt-get update && ...` or `curl -f ... && tar ...`, because the next command nearly always needs what they fetch.

It is a warning because a later command often fails for the same reason. See [the numbers](#the-and-list-rule).

### or-true

Warning. `|| true`, `|| :`, `|| exit 0` or `|| echo ...` after a test, lint or build command. Cleanup such as `docker stop web || true` is not reported.

### continue-on-error

Warning. `continue-on-error: true` on a step or job that runs a test, lint or build command, when nothing in the file reads its `outcome`. Expressions such as `${{ matrix.experimental }}` are not reported.

### zero-tests

Warning. Flags that make a run without tests pass: `--passWithNoTests`, `--pass-with-no-tests`, `--no-tests=pass`, `-DfailIfNoTests=false`, and `npm run test --if-present`.

## Ignoring a finding

At the end of the line, or on its own line directly above, in YAML or in the script:

```yaml
- run: npm run lint || true # falsezero-ignore or-true -- known failures
```

Text after `--` is a reason. Several rules are separated by commas. Without a rule name, every rule is ignored for that line.

## Usage

```text
falsezero [path...] [flags]
```

| Flag | Meaning |
| :-- | :-- |
| `--disable <rule>` | Turn a rule off; repeatable |
| `--ignore <glob>` | Skip matching paths (`*`, `**`, `?`), relative to the path given; repeatable. Quote the glob. |
| `--strict` | Exit 1 on warnings too |
| `--json` | Print a JSON report |
| `--sarif` | Print a SARIF 2.1.0 report |
| `-o`, `--output <file>` | Write the JSON or SARIF report to a file and print the text report |
| `--stdin-filename <name>` | Name for stdin; a `.yml` name means a workflow (default `stdin.sh`) |
| `--no-color` | Disable colour. `NO_COLOR` does the same; `FORCE_COLOR=1` forces it on. |
| `-h`, `--help` | Show help |
| `-v`, `--version` | Show the version |

```sh
npx falsezero .github scripts/deploy.sh
cat deploy.sh | npx falsezero -
cat ci.yml | npx falsezero - --stdin-filename ci.yml --json
```

| Exit code | Meaning |
| :-- | :-- |
| `0` | No errors. Warnings may be present unless `--strict` is set. |
| `1` | Findings |
| `2` | Usage or runtime error, nothing to check, or a file that could not be parsed (when there are no findings) |

### JSON output

```json
{
  "version": 1,
  "summary": { "files": 2, "scripts": 5, "skipped": 0, "errors": 4, "warnings": 1, "ignored": 0 },
  "findings": [
    {
      "rule": "pipefail",
      "severity": "error",
      "file": "examples/leaky/.github/workflows/ci.yml",
      "line": 9,
      "column": 14,
      "message": "...",
      "snippet": "run: npm test --silent | tee test.log",
      "context": "test / Unit tests"
    }
  ],
  "unchecked": []
}
```

(Excerpt: one of five findings, message shortened.) `unchecked` lists files that could not be parsed, `skipped` counts steps and scripts for other shells.

## Integrations

### GitHub Action

```yaml
name: Exit codes
on: pull_request
jobs:
  falsezero:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - uses: UjwalAKrishna/falsezero@v1
```

| Input | Default | Meaning |
| :-- | :-- | :-- |
| `path` | `.` | File or directory to check |
| `args` | empty | Extra flags separated by spaces, for example `--strict`. Quotes are not interpreted. |
| `version` | `latest` | falsezero version or dist-tag to run from npm |

With `args: --sarif --output falsezero.sarif` the job log keeps the text report and the file can be passed to `github/codeql-action/upload-sarif`. That upload step has not been tried yet.

### pre-commit

```yaml
repos:
  - repo: https://github.com/UjwalAKrishna/falsezero
    rev: v1.0.0
    hooks:
      - id: falsezero
```

## Measured on real repositories

The rules were tuned on the workflows and scripts of 20 open source repositories. They were then run, unchanged, on the `.github` folders of 30 others, cloned on 2026-12-28. Two of those had nothing to check. Every finding was read by hand, by the author of the rules.

| 28 repositories, 607 files, 2710 scripts | Count |
| :-- | --: |
| Findings | 35 |
| Correct: the step can fail and stay green | 26 |
| Correct, but the workflow accepts the failure on purpose | 4 |
| Wrong | 5 |
| Files not checked | 1 |

14 of the 28 repositories had no finding. The wrong ones:

- 2: `curl | sh` where a later command in the step fails anyway
- 1: the script compared the value with `null`
- 1: `jq -e` at the end of the pipe already failed on empty input
- 1: the output, not the status, was what the script wanted

All five were fixed afterwards, with fixtures, and errors in steps marked `continue-on-error` are no longer reported. The same run then gives 29 findings, none of them known to be wrong, but these repositories no longer count as unseen. How many false greens it misses was not measured. The file that was not checked holds a multi-line string that the YAML parser rejects.

Repositories: angular, argo-cd, ripgrep, containerd, elasticsearch, etcd, fastapi, playwright, TypeScript, n8n, neovim, nginx, codex, pandas, requests, pytest, rails, redis, rust, scikit-learn, spring-boot, supabase, svelte, tokio, traefik, vite, vue core, webpack.

### The and-list rule

This rule was added later and measured on its own. A first version was tried on 39 repositories and reported 19 lists, of which 10 were wrong, 8 right and 1 unclear. Most of the wrong ones were downloads, so those were dropped. The final version then ran on 32 repositories it had not seen, on workflows, actions and shell scripts, cloned on 2026-12-28. Every finding was read by hand.

| 32 repositories, 4554 files, 6955 scripts | Count |
| :-- | --: |
| `and-list` findings, in 4 repositories | 19 |
| Correct: the script goes on and nothing later notices | 11 |
| Wrong: a later command fails because of it anyway | 8 |

Seventeen of the findings are in shell scripts. In 3575 workflow and action scripts there were two, both wrong. Expect the rule to be useful for build scripts and quiet in workflows. With `--strict`, consider `--disable and-list`.

Among the correct ones are scripts that install a compiler and exit 0 when it does not compile. Whether a later command notices was judged by reading, not by running the scripts.

Repositories: beam, pulsar, superset, crossplane, dask, compose, dotnet runtime, esp-idf, go-ethereum, flux2, consul, vault, home-assistant supervisor, telegraf, jaeger, k3s, knative serving, kubernetes, linkerd2, longhorn, moby, nextcloud, opentelemetry-collector, opencv, zfs, Paddle, pytorch audio, rancher, ray, tekton pipeline, tensorflow, zephyr.

## Limitations

- It knows eight patterns. A clean report does not prove that every failure is seen.
- PowerShell, `cmd`, Python, zsh and fish steps are skipped. So are other CI systems, `Makefile`s and `package.json` scripts.
- In a script without `set -e`, a failure in the middle never stops the script. Only the last command and conditions are checked there.
- A script without a shebang may be sourced by one that sets options, so rules that depend on them stay quiet.
- Steps are checked one at a time. A later step that catches the problem is not seen.
- It does not look at which tests exist, so `node --test "wrong/**"` is not reported.
- `falsezero` checks what is written, not what `${{ }}` expressions or variables turn into.

## Tech stack

TypeScript compiled to ESM. One runtime dependency, [`yaml`](https://www.npmjs.com/package/yaml), for exact positions in workflow files. The shell parser is part of this repository. Tests use `node:test`; `test/claims.test.ts` runs the claims behind the rules against real bash, curl, jq and npm. A claim whose tool is not on `PATH` is skipped, and the output names the tool. Windows has no `jq` by default, so three claims are skipped there until you install it. `REQUIRE_TOOLS=1` turns a missing tool into a failure; CI sets it on Linux and macOS.

## Deploy the site

`website/` is static and has no build step.

```sh
npx wrangler login
npx wrangler pages project create falsezero --production-branch main
npx wrangler pages deploy website --project-name falsezero
```

Static files are cached for 30 days; when you change one, raise its `?v=` number in `website/index.html` or `website/app.js`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md). A small script that falsezero gets wrong is a very useful bug report. Security reports: [SECURITY.md](SECURITY.md).

## Licence

[MIT](LICENSE)
