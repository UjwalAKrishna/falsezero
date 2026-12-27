# Launch pack

Post only after the package is on npm and the site is deployed. Fill in every bracketed placeholder, or delete the sentence.

## Hacker News

Title:

> Show HN: Falsezero – find CI steps that fail and still turn green

First comment:

> A workflow step without `shell:` runs `bash -e`, not `pipefail`. So `npm test | tee test.log` passes when the tests fail. Add `curl` without `--fail`, `echo "v=$(cmd)" >> $GITHUB_OUTPUT`, and `jq` printing the word `null`, and there are quite a few ways for a step to fail and stay green.
>
> falsezero parses workflows and shell scripts, follows the exit status of test, build and download commands under the shell options of each step, and reports where it gets lost. It never runs anything.
>
> I tried to keep false positives low, because a noisy linter gets switched off. On the workflows of 28 repositories that I had not tuned the rules on, 26 of 35 findings were right, 4 were right but accepted on purpose, and 5 were wrong. The README lists what was wrong and what I changed.
>
> ShellCheck and actionlint overlap a little and are both worth running. Neither reports a missing `pipefail` by default, as far as I know. [Check this before posting.]
>
> [Your own story of a check that was green and should not have been.]

## Reddit

Read each subreddit's rules on self-promotion first.

### r/devops

Title: TIL a GitHub Actions step without `shell: bash` has no pipefail

> `run: npm test | tee test.log` is green when the tests fail, because the default is `bash -e {0}`. With `shell: bash` it is `bash --noprofile --norc -eo pipefail {0}`. One line under `defaults.run` fixes it for a whole workflow.
>
> I wrote a small linter for this and six related patterns: `npx falsezero`. [repository link]
>
> Which ones have caught you out?

### r/github

Title: A linter for workflow steps that fail and still show a green check

> It reports lost exit codes: pipes without `pipefail`, `curl` without `--fail`, failures inside `echo "x=$(...)" >> $GITHUB_OUTPUT`, `continue-on-error` that nothing reads. There is an action and SARIF output. It covers bash and sh steps only. [repository link]

## Product Hunt

Tagline (48 characters):

> Find the CI steps that fail and still turn green

Description:

> falsezero is a command line linter for GitHub Actions workflows and shell scripts. It finds commands that can fail while the step exits 0, and says how to keep the status. MIT licensed.

## X

1. `run: npm test | tee test.log` in GitHub Actions is green when your tests fail. The default shell has no pipefail.
2. `curl -o tool https://...` exits 0 on a 404 and saves the error page as your tool. Add `-f`.
3. `echo "v=$(gh release view ...)" >> $GITHUB_OUTPUT` succeeds when gh fails. Assign first, then echo.
4. `npx falsezero` finds these in your workflows and scripts. [repository link]

## LinkedIn

> A green check is only as good as the exit code behind it. falsezero is an open source linter that finds the places in CI workflows where a failed test, build or download is reported as success. It covers GitHub Actions and shell scripts, and it lists its own false positives in the README. [repository link]

## Awesome lists

Read each list's contribution guide first. One pull request per list (verify before submitting).

> [falsezero](https://github.com/UjwalAKrishna/falsezero) - Finds commands in workflows and shell scripts that can fail while the step exits 0.

- `sdras/awesome-actions`, after the Marketplace listing
- `caramelomartins/awesome-linters`
- `analysis-tools-dev/static-analysis`, which has minimum age and star requirements

## Answers to expect

- **ShellCheck already does this.** It has checks that overlap with `masked-status` (SC2155, and the optional SC2312). falsezero knows which options GitHub sets for each step and looks at curl, jq and test flags.
- **`pipefail` breaks `| head`.** It can. That is why the rule reports only tests, builds, downloads and `tee`.
- **`|| true` is there on purpose.** Then it is a warning, and a comment documents it.
