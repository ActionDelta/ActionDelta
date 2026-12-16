# ActionDelta

ActionDelta reports security risks newly introduced by changes to GitHub Actions workflows. It focuses on the PR diff rather than repeating findings that already exist in the base branch.

## What it checks

- New `pull_request_target` triggers, which need careful handling of untrusted pull request code and token permissions.
- New `write-all` or explicit `write` permission scopes.
- New action and reusable-workflow references that are not pinned to a full commit SHA.

Findings are review prompts, not proof that a workflow is exploitable. The action does not execute workflow code, change files, or send evidence to an external service. It uses GitHub's read-only API to compare the base and head workflow files.

## Use it

Add a workflow such as `.github/workflows/actiondelta.yml`:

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
      - uses: YOUR-USER/actiondelta@<full-commit-sha>
        with:
          github-token: ${{ secrets.GITHUB_TOKEN }}
```

Replace the placeholder with the repository and a reviewed full commit SHA. The action does not need a checkout step.

ActionDelta writes GitHub Actions annotations and a workflow summary; it does not post PR comments or require write permissions.

## Current limits

- Analyzes `.yml` and `.yaml` files directly under `.github/workflows/`.
- Reports newly introduced risks only; it is not a general workflow linter.
- Mutable action references are flagged for human review. Pinning to a SHA improves immutability but does not establish that the referenced code is trustworthy.
- The initial rules are intentionally small. Contributions should include a focused regression test and explain likely false positives.

## Develop

Requires Node.js 20 or later to develop; GitHub runs the bundled action on Node.js 24.

```sh
npm install
npm test
npm run build
```

The generated `dist/` bundle is committed because GitHub Actions loads the action from that bundle.

## License

MIT
