import test from "node:test";
import assert from "node:assert/strict";
import { getWorkflowChanges } from "../src/github.js";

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
