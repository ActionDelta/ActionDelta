# Security policy

## Reporting a vulnerability

Please do not open a public issue for security problems.

Use GitHub's private vulnerability reporting instead: go to the
[Security tab](https://github.com/ActionDelta/ActionDelta/security) of this
repository and choose "Report a vulnerability".

Useful details to include:

- the version or commit SHA you tested;
- a minimal workflow or PR diff that reproduces the problem;
- what you expected to happen and what happened instead.

## What counts as a security issue

- The action runs, evaluates, or writes anything it should not.
- The `github-token` input is exposed in logs, annotations, or the job summary.
- A crafted workflow file can make the action crash, hang, or misreport in a way that hides a risky change.

A missed detection, such as a risky pattern the rules do not cover yet, is not a vulnerability. Please open a regular issue for those.

## Supported versions

There are no tagged releases yet. Fixes are made on `main`; users pin to a
commit SHA and should move to the latest one.
