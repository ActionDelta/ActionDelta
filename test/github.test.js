import test from "node:test";
import assert from "node:assert/strict";
import { getWorkflowChanges, run } from "../src/github.js";

function createRunFixture(failOnFindings) {
  const baseSource = "name: CI\non: push\n";
  const headSource = `${baseSource}permissions:\n  contents: write\n`;
  const client = {
    rest: {
      pulls: { listFiles: () => {} },
      repos: {
        getContent: async ({ ref }) => ({
          data: {
            type: "file",
            content: Buffer.from(ref === "base-sha" ? baseSource : headSource).toString("base64"),
          },
        }),
      },
    },
    paginate: async () => [
      { filename: ".github/workflows/ci.yml", status: "modified" },
    ],
  };
  const warnings = [];
  const failures = [];
  const summary = {
    written: false,
    addHeading() {
      return this;
    },
    raw: "",
    addRaw(text) {
      this.raw += text;
      return this;
    },
    addTable(rows) {
      this.rows = rows;
      return this;
    },
    async write() {
      this.written = true;
    },
  };
  const outputs = {};
  const core = {
    setOutput: (name, value) => { outputs[name] = value; },
    getBooleanInput: (name) => {
      assert.equal(name, "fail-on-findings");
      return failOnFindings;
    },
    getInput: () => "read-token",
    warning: (message) => warnings.push(message),
    info() {},
    setFailed: (message) => failures.push(message),
    summary,
  };
  const context = {
    eventName: "pull_request",
    repo: { owner: "upstream", repo: "project" },
    payload: {
      pull_request: {
        number: 12,
        base: { sha: "base-sha" },
        head: {
          sha: "head-sha",
          repo: { full_name: "contributor/project" },
        },
      },
    },
  };

  return {
    core,
    outputs,
    context,
    github: { getOctokit: () => client },
    warnings,
    failures,
    summary,
  };
}

test("reads only changed workflow files from the PR base and head", async () => {
  const calls = [];
  const files = [
    { filename: ".github/workflows/ci.yml", status: "modified" },
    { filename: ".github/workflows/docs/readme.yml", status: "modified" },
    { filename: ".github/workflows/notes.txt", status: "modified" },
  ];
  const client = {
    rest: {
      pulls: { listFiles: () => {} },
      repos: {
        getContent: async (request) => {
          calls.push(request);
          const contents =
            request.ref === "base-sha"
              ? "name: CI\non: push\n"
              : "name: CI\non: push\npermissions:\n  contents: write\n";
          return {
            data: {
              type: "file",
              content: Buffer.from(contents).toString("base64"),
            },
          };
        },
      },
    },
    paginate: async (_endpoint, request) => {
      assert.equal(request.pull_number, 12);
      return files;
    },
  };
  const context = { repo: { owner: "upstream", repo: "project" } };
  const pullRequest = {
    number: 12,
    base: { sha: "base-sha" },
    head: {
      sha: "head-sha",
      repo: { full_name: "contributor/project" },
    },
  };

  const changes = await getWorkflowChanges(client, context, pullRequest);

  assert.equal(changes.length, 1);
  assert.equal(changes[0].filename, ".github/workflows/ci.yml");
  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls.map(({ owner, repo, ref }) => ({ owner, repo, ref })),
    [
      { owner: "upstream", repo: "project", ref: "base-sha" },
      { owner: "contributor", repo: "project", ref: "head-sha" },
    ],
  );
});

test("fails the action when fail-on-findings is enabled", async () => {
  const fixture = createRunFixture(true);

  await run(fixture);

  assert.equal(fixture.warnings.length, 1);
  assert.equal(fixture.summary.written, true);
  assert.deepEqual(fixture.failures, ["ActionDelta found 1 newly introduced risk(s)."]);
});

test("keeps the action successful by default when findings exist", async () => {
  const fixture = createRunFixture(false);

  await run(fixture);

  assert.equal(fixture.warnings.length, 1);
  assert.equal(fixture.summary.written, true);
  assert.deepEqual(fixture.failures, []);
});

test("reports a workflow change beyond the first 100 PR files", async () => {
  const fixture = createRunFixture(true);
  const client = fixture.github.getOctokit();
  const firstPage = Array.from({ length: 100 }, (_, i) => ({
    filename: `docs/page-${i}.md`,
    status: "modified",
  }));
  const workflow = ".github/workflows/late.yml";
  client.paginate = async (endpoint, request) => {
    assert.equal(endpoint, client.rest.pulls.listFiles);
    assert.equal(request.pull_number, 12);
    assert.equal(request.per_page, 100);
    return [...firstPage, { filename: workflow, status: "modified" }];
  };
  const locations = [];
  fixture.core.warning = (_message, location) => locations.push(location.file);

  await run(fixture);

  assert.deepEqual(locations, [workflow]);
  assert.deepEqual(fixture.failures, ["ActionDelta found 1 newly introduced risk(s)."]);
});

test("publishes only the documented fields even when findings block the PR", async () => {
  const fixture = createRunFixture(true);
  await run(fixture);

  assert.equal(fixture.outputs["findings-count"], "1");
  assert.deepEqual(JSON.parse(fixture.outputs["findings-json"]), [{
    code: "permissions.write",
    severity: "medium",
    file: ".github/workflows/ci.yml",
    line: 4,
    subject: "permissions.contents",
    message: 'This grants write access to the "contents" permission scope. Confirm it is required and limited to the job that needs it.',
  }]);
  assert.equal(fixture.failures.length, 1);
});

test("writes a clean summary even when fail-on-findings is enabled", async () => {
  const fixture = createRunFixture(true);
  fixture.github.getOctokit().paginate = async () => [];

  await run(fixture);

  assert.deepEqual(fixture.outputs, { "findings-count": "0", "findings-json": "[]" });
  assert.equal(fixture.summary.written, true);
  assert.match(fixture.summary.raw, /No new risks found/);
  assert.deepEqual(fixture.failures, []);
  assert.deepEqual(fixture.warnings, []);
});

test("skips non-PR events before reading the token or creating a GitHub client", async () => {
  const fixture = createRunFixture(false);
  fixture.context.eventName = "push";
  fixture.core.getInput = () => assert.fail("unexpected token read");
  fixture.github.getOctokit = () => assert.fail("unexpected GitHub client");

  await run(fixture);

  assert.deepEqual(fixture.outputs, { "findings-count": "0", "findings-json": "[]" });
  assert.equal(fixture.summary.written, false);
  assert.deepEqual(fixture.failures, []);
});

test("serializes multiple findings as JSON, including quotes and line breaks", async () => {
  const fixture = createRunFixture(false);
  const files = [".github/workflows/one.yml", '.github/workflows/two"\nthree.yml'];
  fixture.github.getOctokit().paginate = async () => files.map((filename) => ({ filename, status: "modified" }));
  await run(fixture);
  assert.equal(fixture.outputs["findings-count"], "2");
  const json = fixture.outputs["findings-json"];
  assert.doesNotMatch(json, /[\r\n]/);
  assert.deepEqual(JSON.parse(json).map((finding) => finding.file), files);
});

test("links each summary location to the workflow at the fork head", async () => {
  const fixture = createRunFixture(false);
  await run(fixture);
  assert.equal(fixture.summary.rows[1][2],
    '<a href="https://github.com/contributor/project/blob/head-sha/.github/workflows/ci.yml#L4">.github/workflows/ci.yml:4</a>');
});

test("encodes workflow path segments separately from the summary text", async () => {
  const fixture = createRunFixture(false);
  fixture.context.serverUrl = "https://git.example.org";
  fixture.github.getOctokit().paginate = async () => [
    { filename: '.github/workflows/测试 #1?%|"<&>.yml', status: "added" },
  ];
  await run(fixture);
  assert.equal(fixture.summary.rows[1][2],
    '<a href="https://git.example.org/contributor/project/blob/head-sha/.github/workflows/%E6%B5%8B%E8%AF%95%20%231%3F%25%7C%22%3C%26%3E.yml#L4">.github/workflows/测试 #1?%&#124;"&lt;&amp;&gt;.yml:4</a>');
});
