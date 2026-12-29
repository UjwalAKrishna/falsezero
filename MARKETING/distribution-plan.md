# Distribution plan

Work through the steps in order. Items marked "verify" depend on a third party and were not tested.

## The name

Checked on 2026-12-28: `falsezero` was free on npm and PyPI. An unrelated GitHub repository, `VGokulsai/falsezero`, holds a paper. The working name `falsegreen` is taken on npm and PyPI. `falsezero.pages.dev` did not resolve, so it is probably free (verify when creating the project).

## 1. Repository

- [ ] Check the history for anything that should not be public, then make the repository public. npm provenance and the Marketplace both need that.
- [ ] Enable private vulnerability reporting; SECURITY.md points to it.
- [ ] Settings > General > Social preview: upload `assets/og-preview.png`.

Description and topics are already set.

## 2. npm

- [ ] `npm view falsezero` still says "not found".
- [ ] Create a short-lived npm token that may publish.
- [ ] GitHub: Settings > Environments, create `npm`, add the token as the secret `NPM_TOKEN`. `release.yml` uses it when it is there, and trusted publishing when it is not.
- [ ] After the first release, configure the trusted publisher on npmjs.com (owner `UjwalAKrishna`, repository `falsezero`, workflow `release.yml`, environment `npm`), then delete the secret and revoke the token.

## 3. Release v1.0.0

- [ ] Change `[Unreleased]` in CHANGELOG.md to `[1.0.0]` with the date.
- [ ] Release branch from `develop`, pull request into `main`, merge when CI is green.
- [ ] Tag `main` with `v1.0.0` and push the tag. `release.yml` publishes to npm, creates the GitHub Release and moves the `v1` tag.
- [ ] In an empty directory, run `npx falsezero --version`.

## 4. GitHub Actions Marketplace

- [ ] Edit the `v1.0.0` release and tick "Publish this Action to the GitHub Marketplace". Categories: Code quality; Continuous integration.
- [ ] Check that the action name `falsezero` is accepted (verify: names must be unique).
- [ ] Run the workflow from the README in a test repository, with and without findings.
- [ ] Try `args: --sarif --output falsezero.sarif` with `github/codeql-action/upload-sarif` and update the README, which says this has not been tried.

## 5. pre-commit

- [ ] `pre-commit try-repo https://github.com/UjwalAKrishna/falsezero falsezero --all-files` in a test repository.

## 6. Cloudflare Pages

- [ ] `npx wrangler pages project create falsezero --production-branch main`, then `npx wrangler pages deploy website --project-name falsezero`.
- [ ] If the address gets a suffix, replace the URL in `website/`, `package.json`, `scripts/demo/capture.mjs`, `README.md` and these documents, and record the demo again.

## 7. Announce

Use `launch-pack.md` after steps 1 to 6, one channel at a time.

## A channel that fits this tool

Pull requests to open source projects that fix one reported line each. Read the project's contribution guide, check by hand that the finding is right, fix it, and explain the failure in the pull request. Mention the tool only where it is relevant. Never open these in bulk.
