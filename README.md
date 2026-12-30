# ActionDelta

A GitHub Action that reviews pull requests touching `.github/workflows/` and reports security risks the PR introduces. It compares the workflow files on the base and head of the PR, so it flags what changed rather than everything that was already there.

## What it flags

| Change | Why it gets flagged |
| --- | --- |
| A new `pull_request_target` trigger | The workflow runs in the context of the base repository, with access to secrets and a token that may have write access. Combined with a checkout of PR code, this is a common route to compromise. |
| A new `write-all` or explicit `write` permission | Broader token scope than the job may need. |
| A new `uses:` reference to an action or reusable workflow that is not pinned to a full commit SHA | Tags and branches can be moved after review. |
| A new `secrets: inherit` on a reusable workflow call | The called workflow receives all of the caller's secrets. Pass only the secrets it needs with an explicit mapping. |

`secrets: inherit` is checked only on jobs that newly add the literal value. Existing inheritance, removed inheritance and explicit secret mappings are not reported, and the action does not inspect the called workflow or secret values.

For example, a PR with this diff would produce two findings:

```diff
 on:
-  pull_request:
+  pull_request_target:

 jobs:
   build:
     steps:
-      - uses: actions/checkout@8e5e7e5ab8b370d6c329ec480221332ada57f0ab
+      - uses: actions/checkout@v4
```

A finding is a prompt for a human reviewer. It does not mean the workflow is exploitable, and a clean run does not mean it is safe.

## What it does not do

- It does not execute any workflow code.
- It does not modify files or post PR comments.
- It does not send data to external services. All it uses is GitHub's read-only API to fetch the base and head versions of the changed workflow files.

Results appear as GitHub Actions annotations and in the job summary.

## Live demo

[Demo PR #2](https://github.com/ActionDelta/actiondelta-demo/pull/2) shows three intentionally introduced findings. Its check fails by design because `fail-on-findings` is enabled. The risky fixture job is disabled with `if: false` and does not execute.

![ActionDelta annotations and job summary from the demo PR](img/screenshot.png)

## Usage

Create `.github/workflows/actiondelta.yml`:

```yaml
name: ActionDelta

on:
  pull_request:
    paths:
      - ".github/workflows/**"

permissions:
  contents: read
  pull-requests: read

jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: ActionDelta/ActionDelta@ffd222fcf8a010187017a38f8ad10f3bc975a175 # v1
        with:
          github-token: ${{ secrets.GITHUB_TOKEN }}
          fail-on-findings: true
```

The example pins the commit published for [ActionDelta v1](https://github.com/ActionDelta/ActionDelta/releases/tag/v1). To update, review the release and replace the pin with its full commit SHA. Full commit SHAs are immutable; version tags such as `v1` can move when compatible updates are published. No `actions/checkout` step is needed.

### Inputs

| Name | Required | Description |
| --- | --- | --- |
| `github-token` | yes | Token with `contents: read` and `pull-requests: read`. `secrets.GITHUB_TOKEN` is enough. |
| `fail-on-findings` | no | Fail the check when the PR introduces findings. Defaults to `false`; set to `true` to make the check blocking. |

### Outputs

Give the action step an ID, for example `id: delta`. Later steps can read
`steps.delta.outputs.findings-count` (a decimal string) and
`fromJSON(steps.delta.outputs.findings-json)` (an array). Each entry has
string fields `code`, `severity`, `file`, `subject` and `message`, plus a
one-based numeric `line`. Findings follow the same order as the annotations.

Clean PRs and skipped non-PR events return `0` and `[]`. The outputs are set
before `fail-on-findings` marks a step as failed. Use `if: always()` when a
later step should also run after a failure. Treat filenames and subjects as
untrusted data and pass JSON through an environment variable when using a
shell.

### Troubleshooting read errors

Check the **GITHUB_TOKEN Permissions** section of the job's **Set up job** log. The job needs `pull-requests: read` to list changed files and `contents: read` to fetch workflow files. If the job defines its own `permissions`, include both there. Never print the token.

- **403 Forbidden** — Identify which read failed. For a file listing, check pull request access on the base repository. For a file download, check contents access to the repository holding that revision.
- **404 Not Found** — Check the path and SHA from the event, not just the current branch. A rename uses the old path at the base SHA and the new path at the head SHA. For a fork, look up the head file in the fork. A resource the token cannot read may also appear missing.
- **The pull request's head repository is unavailable.** — The event lacks the source repository name. Check whether the fork still exists. If it was deleted, ask the author to resubmit from an available repository. Retrying the same event cannot supply the missing name.

These checks require no write permissions or checkout of pull request code.

## How it fits with existing tools

ActionDelta is a narrow PR-diff check, not a replacement for established workflow security tools:

| Tool | Focus |
| --- | --- |
| [zizmor](https://github.com/zizmorcore/zizmor) | Broad static security analysis for GitHub Actions and related configuration. Use it for deeper coverage; ActionDelta focuses on newly introduced workflow risks. |
| [poutine](https://github.com/boostsecurityio/poutine) | Supply-chain security scanning for build pipelines. |
| [actionlint](https://github.com/rhysd/actionlint) | Static validation of GitHub Actions workflow files. |
| [OpenSSF Scorecard](https://github.com/ossf/scorecard) | Security-health checks for open-source repositories. |

ActionDelta's intended niche is a low-noise review of what a workflow PR newly introduces. It uses read-only GitHub permissions, does not require checkout, and reports via check annotations and the job summary.

## Limitations

- Only `.yml` and `.yaml` files directly under `.github/workflows/` are analyzed.
- Only newly introduced risks are reported. This is not a general workflow linter, and existing issues on the base branch are ignored.
- Pinning to a SHA makes a reference immutable. It does not tell you the referenced code is trustworthy.
- The rule set is small on purpose. Each rule has to be useful enough that reviewers don't learn to ignore it.

## Contributing

New rules and fixes are welcome. Please include:

- a regression test that covers the change;
- a short note on the false positives you expect from the rule.

## Development

Node.js 20 or later is required locally. The bundled action runs on Node.js 24 on GitHub's runners.

```sh
npm install
npm test
npm run build
```

`dist/` is committed on purpose: GitHub loads the action directly from that bundle, so rebuild it before committing source changes.

## License

[MIT](LICENSE)
