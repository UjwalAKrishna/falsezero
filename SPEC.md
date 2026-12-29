# falsezero: product specification

## 1. Problem and scope
A CI step runs `npm test | tee test.log`. The tests fail, `tee` succeeds, the step exits 0 and the check is green.
`falsezero` reads GitHub Actions workflows, composite actions and shell scripts and reports the commands that can
fail while the step still exits 0.

One sharp problem: **find the exit codes that lie, with few enough false positives to leave the check switched on.**

Out of scope: general shell style (ShellCheck does that), workflow syntax (actionlint does that), workflow security
(zizmor does that), PowerShell, `cmd` and Python steps, other CI systems, automatic fixes, config files, any network call.

## 2. Stack
- TypeScript, compiled with `tsc` to ESM in `dist/`. Node `>=22`.
- One runtime dependency: `yaml` (ISC, itself without dependencies). Findings need the exact line of a command inside a
  block scalar, and YAML cannot be read reliably with regular expressions.
- The shell parser is written in this repository. It covers the POSIX and bash grammar found in CI scripts.
- Dev dependencies only: `typescript`, `@types/node`, `@biomejs/biome`. Tests use `node:test` on the TypeScript sources.

## 3. CLI contract
`falsezero [path...] [flags]`. Each path is a file or a directory and defaults to `.`. `-` reads stdin.

| Flag | Meaning |
| :-- | :-- |
| `--stdin-filename <name>` | Name for stdin input. A `.yml` or `.yaml` name reads it as a workflow or action. Default `stdin.sh`. |
| `--disable <rule>` | Turn a rule off; repeatable. |
| `--ignore <glob>` | Skip matching paths; repeatable. |
| `--strict` | Exit 1 on warnings too. |
| `--json` / `--sarif` | Print a JSON or SARIF 2.1.0 report instead of text. |
| `-o, --output <file>` | Write the JSON or SARIF report to a file and still print the text report. |
| `--no-color` | Disable colour. `NO_COLOR` is honoured; `FORCE_COLOR=1` forces colour on. |
| `-h, --help`, `-v, --version` | Usual meaning. |

Exit codes: `0` no errors (warnings are allowed without `--strict`), `1` findings, `2` usage or runtime error, nothing to check, or a file that could not
be read as shell or YAML. A linter about false greens must not be green about files it did not check.

### What is read
In a directory: `.github/workflows/*.yml|yaml`, `action.yml|yaml` and `*.sh|*.bash`. Inside a git work tree the file
list comes from git. Steps and scripts for other shells (`pwsh`, `cmd`, `python`, zsh, fish) are skipped and counted.

### Shell options
Rules depend on whether `errexit` and `pipefail` are on. For workflows this follows GitHub's documentation: no `shell` means
`bash -e {0}` (no `pipefail`), `shell: bash` means `bash --noprofile --norc -eo pipefail {0}`, `shell: sh` means `sh -e {0}`, and
a custom template is read for its flags. `defaults.run.shell` is followed. In scripts the shebang flags and `set` count.
A script without a shebang may be sourced by another, so its options are unknown and rules that need them stay quiet.

### Rules
| Rule | Severity | Reports |
| :-- | :-- | :-- |
| `curl-no-fail` | error | `curl` without `--fail` where an HTTP error page would pass as success |
| `jq-null` | error | `jq` without `-e` used as a condition, or its `null` output tested with `-z` / `-n` |
| `pipefail` | error | A test, build or download command piped into a filter such as `tee` without `pipefail` |
| `masked-status` | error | A command substitution whose failure is hidden by `export`, `local` or `echo`, and `$?` read after a command that always succeeds |
| `and-list` | warning | `a && b` under `set -e` where `a` is a test, build, script or `cd` before one, and the list does not end the script: a failing `a` skips `b` and the script goes on |
| `or-true` | warning | `|| true` (or `|| echo`, `|| exit 0`) after a test, lint or build command |
| `continue-on-error` | warning | `continue-on-error: true` on a step or job that runs such a command and whose `outcome` nothing reads |
| `zero-tests` | warning | Flags that make a run with no tests pass: `--passWithNoTests`, `--no-tests=pass`, `npm run test --if-present` and similar |

Errors are statuses lost by accident. Warnings are statuses given up on purpose in the text of the script, and `and-list`,
whose findings are too often caught by a later command to fail a build (measured in the README).

`and-list` follows bash: the end of a function call or of a subshell still stops the script, the end of a group, `if`, `case` or
loop does not. Not reported: lists with `||`, conditions, `&& exit`, `&& x=1` and other lists that ask a question, a following read
of `$?`, and downloads and package installs before `&&`, because the next command needs what they fetch.

`pipefail` leaves out a download piped into a shell when a later, unconditional command in the same list runs the tool named in the
URL, or changes the mode or owner of a file with that name, and the tool is not part of GitHub's runner images.

### Ignoring a finding
`# falsezero-ignore <rule>[, <rule>]` at the end of the line, or on its own line directly above. Text after `--` is a reason.
Without a rule name every rule is ignored for that line. Works in YAML and in shell comments.

## 4. Structure
```
src/cli.ts          arguments, exit codes, wiring
src/discover.ts     file discovery
src/shell.ts        shell parser: text in, syntax tree out
src/commands.ts     what a command is: wrappers, test/build commands, curl and jq options
src/analyze.ts      the shell rules
src/workflow.ts     run steps, their shell and their lines from YAML; continue-on-error
src/check.ts        one file in, findings out; ignore comments
src/report.ts       text, JSON and SARIF
test/fixtures/<rule>/{bad,good}.*   at least one failing and one passing fixture per rule
examples/           sample project for docs, demo and smoke tests
action.yml          composite GitHub Action
```

## 5. Test plan
- Parser: constructs found in CI scripts, positions, syntax errors.
- Every rule: a `bad` fixture whose exact finding lines are asserted, a `good` fixture with none, and an ignored case.
- Claims about bash, curl and jq are run for real against a local HTTP server where those tools are present. A skipped claim
  names the missing tool; `REQUIRE_TOOLS=1` (Linux and macOS CI) makes it a failure.
- CLI: exit codes, stdin, JSON, SARIF, `--output`, nothing-to-check and unparseable input.
- A measured run on workflow files of several open source repositories, every finding read by hand, counts in the README.

## 6. Left out of the first version
Scripts without `set -e`, PowerShell, GitLab CI and other systems, `package.json`
scripts, checking that the tests a command names exist, automatic fixes.

## 7. Release
npm package `falsezero` 1.0.0 published by `release.yml` on a `v*` tag; GitHub Action `UjwalAKrishna/falsezero@v1`;
pre-commit hook; static site in `website/` for Cloudflare Pages project `falsezero`.
