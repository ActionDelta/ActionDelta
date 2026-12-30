"use strict";

import test from "node:test";
import assert from "node:assert/strict";
import { analyzeChanges, analyzeWorkflow, isWorkflowPath } from "../src/analyze.js";

test("only recognizes workflow files at the supported path", () => {
  assert.equal(isWorkflowPath(".github/workflows/ci.yml"), true);
  assert.equal(isWorkflowPath(".github/workflows/release.yaml"), true);
  assert.equal(isWorkflowPath(".github/workflows/nested/ci.yml"), false);
  assert.equal(isWorkflowPath("workflows/ci.yml"), false);
});

test("reports only risks introduced by the change", () => {
  const existing = `
name: CI
on: push
jobs:
  test:
    permissions:
      contents: write
    steps:
      - uses: actions/checkout@v4
`;
  const changed = `${existing}      - run: npm test\n`;

  assert.deepEqual(
    analyzeChanges([
      {
        filename: ".github/workflows/ci.yml",
        baseSource: existing,
        headSource: changed,
      },
    ]),
    [],
  );
});

test("reports new broad permissions, mutable action refs, and pull_request_target", () => {
  const findings = analyzeWorkflow(
    `
name: CI
on: pull_request_target
permissions: write-all
jobs:
  test:
    steps:
      - uses: actions/checkout@v4
      - uses: ./local-action
      - uses: docker://node:20
`,
    ".github/workflows/ci.yml",
  );

  assert.deepEqual(
    findings.map((finding) => finding.code).sort(),
    [
      "action.mutable-ref",
      "permissions.write-all",
      "trigger.pull-request-target",
    ].sort(),
  );
  assert.ok(findings.every((finding) => finding.line > 0));
});

test("recognizes pinned actions and read-only permissions as lower risk", () => {
  const findings = analyzeWorkflow(
    `
name: CI
on: pull_request
permissions:
  contents: read
jobs:
  test:
    steps:
      - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567
`,
    ".github/workflows/ci.yml",
  );

  assert.deepEqual(findings, []);
});

test("reports a permission added in a modified workflow", () => {
  const findings = analyzeChanges([
    {
      filename: ".github/workflows/ci.yml",
      baseSource: "name: CI\non: push\npermissions:\n  contents: read\n",
      headSource: "name: CI\non: push\npermissions:\n  contents: read\n  packages: write\n",
    },
  ]);

  assert.equal(findings.length, 1);
  assert.equal(findings[0].code, "permissions.write");
  assert.equal(findings[0].subject, "permissions.packages");
});

test("reports a mutable action added at a new step even when that action already exists", () => {
  const findings = analyzeChanges([
    {
      filename: ".github/workflows/ci.yml",
      baseSource: "name: CI\non: push\njobs:\n  test:\n    steps:\n      - uses: actions/checkout@v4\n",
      headSource:
        "name: CI\non: push\njobs:\n  test:\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/checkout@v4\n",
    },
  ]);

  assert.equal(findings.length, 1);
  assert.equal(findings[0].code, "action.mutable-ref");
});

test("does not report findings when a risky workflow is removed", () => {
  const findings = analyzeChanges([
    {
      filename: ".github/workflows/ci.yml",
      baseSource: "name: CI\non: pull_request_target\npermissions: write-all\n",
      headSource: null,
    },
  ]);

  assert.deepEqual(findings, []);
});

test("fails explicitly on invalid workflow YAML", () => {
  assert.throws(
    () => analyzeWorkflow("name: [", ".github/workflows/ci.yml"),
    /\.github\/workflows\/ci\.yml:/,
  );
});

test("reports a new write in the correct job even when another job already has it", () => {
  const baseSource = `name: CI
on: push
jobs:
  build:
    permissions:
      contents: write
  publish:
    permissions:
      contents: read
`;
  const findings = analyzeChanges([
    {
      filename: ".github/workflows/ci.yml",
      baseSource,
      headSource: baseSource.replace("contents: read", "contents: write"),
    },
  ]);

  assert.equal(findings.length, 1);
  assert.equal(findings[0].code, "permissions.write");
  assert.equal(findings[0].subject, "jobs.publish.permissions.contents");
  assert.equal(findings[0].line, 9);
});

test("adding read-only job permissions produces no findings", () => {
  const baseSource = "name: CI\non: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n";
  assert.deepEqual(
    analyzeChanges([
      {
        filename: ".github/workflows/ci.yml",
        baseSource,
        headSource: baseSource + "    permissions:\n      contents: read\n",
      },
    ]),
    [],
  );
});

test("orders findings by file, then line, then code regardless of change order", () => {
  const ci = {
    filename: ".github/workflows/ci.yml",
    headSource: `on: pull_request_target
jobs:
  build:
    permissions: { contents: write }
    steps:
      - uses: actions/checkout@v4
`,
  };
  // A flow mapping puts both findings on the same line. The analyzer visits
  // permissions before actions, so the code tie-breaker changes their order.
  const release = {
    filename: ".github/workflows/release.yml",
    headSource: "jobs: { ship: { permissions: write-all, steps: [{ uses: actions/checkout@v4 }] } }",
  };

  const findings = analyzeChanges([release, ci]);
  assert.deepEqual(analyzeChanges([ci, release]), findings);
  assert.deepEqual(findings.map(({ file, line, code }) => [file, line, code]), [
    [ci.filename, 1, "trigger.pull-request-target"],
    [ci.filename, 4, "permissions.write"],
    [ci.filename, 6, "action.mutable-ref"],
    [release.filename, 1, "action.mutable-ref"],
    [release.filename, 1, "permissions.write-all"],
  ]);
});

test("moving lines preserves fingerprints but changing a subject produces a new finding", () => {
  const filename = ".github/workflows/ci.yml";
  const baseSource = `permissions: { contents: write }
jobs:
  build:
    steps:
      - uses: actions/checkout@v4
`;
  const moved = "# A new comment shifts every line\n" + baseSource;
  assert.deepEqual(analyzeChanges([{ filename, baseSource, headSource: moved }]), []);

  const headSource = moved
    .replace("contents: write", "contents: write, packages: write, issues: write")
    .replace("actions/checkout@v4", "actions/setup-node@v4");
  const findings = analyzeChanges([{ filename, baseSource, headSource }]);
  assert.deepEqual(findings.map((finding) => finding.subject).sort(), [
    "jobs.build.steps.0:actions/setup-node@v4",
    "permissions.issues",
    "permissions.packages",
  ]);
  assert.equal(new Set(findings.map((finding) => finding.fingerprint)).size, 3);
});

test("reports newly inherited secrets on a reusable workflow call", () => {
  const filename = ".github/workflows/ci.yml";
  const baseSource = `name: CI
on: pull_request
jobs:
  call:
    uses: owner/repo/.github/workflows/ci.yml@0123456789abcdef0123456789abcdef01234567
`;
  const findings = analyzeChanges([
    {
      filename,
      baseSource,
      headSource: `${baseSource}    secrets: inherit\n`,
    },
  ]);

  assert.deepEqual(findings, [
    {
      code: "secrets.inherit",
      severity: "high",
      file: filename,
      line: 6,
      subject: "jobs.call.secrets",
      message: "This passes all of the caller's secrets to the called workflow. Pass only the secrets it needs with an explicit mapping.",
      fingerprint: `secrets.inherit:${filename}:jobs.call.secrets`,
    },
  ]);
});

test("does not report existing, removed, or explicit secrets", () => {
  const filename = ".github/workflows/ci.yml";
  const baseSource = `name: CI
on: pull_request
jobs:
  call:
    uses: owner/repo/.github/workflows/ci.yml@0123456789abcdef0123456789abcdef01234567
    secrets: inherit
`;
  const withoutInheritance = baseSource.replace("    secrets: inherit\n", "");
  const explicitMapping = baseSource.replace(
    "    secrets: inherit\n",
    "    secrets:\n      deploy_token: ${{ secrets.DEPLOY_TOKEN }}\n",
  );

  assert.deepEqual(
    analyzeChanges([{ filename, baseSource, headSource: baseSource }]),
    [],
  );
  assert.deepEqual(
    analyzeChanges([{ filename, baseSource, headSource: withoutInheritance }]),
    [],
  );
  assert.deepEqual(
    analyzeChanges([{ filename, baseSource: withoutInheritance, headSource: explicitMapping }]),
    [],
  );
});

test("reports only the job that newly inherits secrets", () => {
  const filename = ".github/workflows/ci.yml";
  const baseSource = `name: CI
on: pull_request
jobs:
  existing:
    uses: owner/repo/.github/workflows/existing.yml@0123456789abcdef0123456789abcdef01234567
    secrets: inherit
`;
  const headSource = `${baseSource}  added:
    uses: owner/repo/.github/workflows/added.yml@0123456789abcdef0123456789abcdef01234567
    secrets: inherit
  explicit:
    uses: owner/repo/.github/workflows/explicit.yml@0123456789abcdef0123456789abcdef01234567
    secrets:
      token: \${{ secrets.TOKEN }}
`;
  const findings = analyzeChanges([{ filename, baseSource, headSource }]);

  assert.deepEqual(
    findings.map(({ code, line, subject, fingerprint }) => ({ code, line, subject, fingerprint })),
    [
      {
        code: "secrets.inherit",
        line: 9,
        subject: "jobs.added.secrets",
        fingerprint: `secrets.inherit:${filename}:jobs.added.secrets`,
      },
    ],
  );
});

test("only reports newly introduced mutable reusable workflow calls", () => {
  const workflow = (ref) => `on: push
jobs:
  verify:
    uses: owner/repo/.github/workflows/ci.yml@${ref}
`;
  const filename = ".github/workflows/caller.yml";
  const pinned = workflow("0123456789abcdef0123456789abcdef01234567");
  const tagged = workflow("v1");
  const changes = (baseSource, headSource) =>
    analyzeChanges([{ filename, baseSource, headSource }]);

  const findings = changes(pinned, tagged);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].code, "action.mutable-ref");
  assert.equal(findings[0].line, 4);
  assert.deepEqual(changes(tagged, pinned), []);
  assert.deepEqual(changes(tagged, `name: Updated caller\n${tagged}`), []);
});
