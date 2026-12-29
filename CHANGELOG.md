# Changelog

All notable changes to this project are documented here. The format follows Keep a Changelog and the project uses Semantic Versioning.

## [1.0.0] - 2026-12-29

First version, to be released as 1.0.0.

### Added

- Eight rules: `curl-no-fail`, `jq-null`, `pipefail`, `masked-status`, `and-list`, `or-true`, `continue-on-error`, `zero-tests`
- Checks for GitHub Actions workflows, composite actions and shell scripts, following the shell options of each step
- `# falsezero-ignore` comments, `--disable`, `--ignore` and `--strict`
- Text, JSON and SARIF reports, and stdin input
- GitHub Action and pre-commit hook
- Test output that names the claims it could not run and the tool that is missing

### Fixed

- `curl ... | sh` is no longer reported when a later command in the step fails without the installed tool
- A script with a byte order mark or a no-break space, or with a stray `|` or `(` in the list of a `for`, used up all memory
- A `jq` filter with a long key name could take minutes to check
