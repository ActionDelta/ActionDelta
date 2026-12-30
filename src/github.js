"use strict";

import { analyzeChanges, isWorkflowPath } from "./analyze.js";

function splitRepository(fullName) {
  const [owner, repo] = fullName.split("/");
  if (!owner || !repo) throw new Error(`Invalid repository name: ${fullName}`);
  return { owner, repo };
}

async function getFile(client, repository, path, ref) {
  const response = await client.rest.repos.getContent({
    ...repository,
    path,
    ref,
  });

  if (Array.isArray(response.data) || response.data.type !== "file" || !response.data.content) {
    throw new Error(`Could not read workflow file "${path}" at ${ref}`);
  }

  return Buffer.from(response.data.content, "base64").toString("utf8");
}

async function getWorkflowChanges(client, context, pullRequest) {
  const baseRepository = {
    owner: context.repo.owner,
    repo: context.repo.repo,
  };
  const headRepositoryName = pullRequest.head.repo && pullRequest.head.repo.full_name;
  if (!headRepositoryName) {
    throw new Error("The pull request's head repository is unavailable.");
  }
  const headRepository = splitRepository(headRepositoryName);
  const files = await client.paginate(client.rest.pulls.listFiles, {
    ...baseRepository,
    pull_number: pullRequest.number,
    per_page: 100,
  });

  const workflowFiles = files.filter((file) => {
    return isWorkflowPath(file.filename) ||
      (file.previous_filename && isWorkflowPath(file.previous_filename));
  });

  return Promise.all(
    workflowFiles.map(async (file) => {
      const oldPath = file.previous_filename || file.filename;
      const baseSource =
        file.status === "added"
          ? null
          : await getFile(client, baseRepository, oldPath, pullRequest.base.sha);
      const headSource =
        file.status === "removed"
          ? null
          : await getFile(client, headRepository, file.filename, pullRequest.head.sha);

      return {
        filename: file.filename,
        baseSource,
        headSource,
      };
    }),
  );
}

function escapeMarkdownCell(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\|/g, "&#124;")
    .replace(/`/g, "&#96;")
    .replace(/[\r\n]+/g, " ");
}

function locationLink(serverUrl, head, finding) {
  const path = finding.file.split("/").map(encodeURIComponent).join("/");
  const label = escapeMarkdownCell(`${finding.file}:${finding.line}`);
  const href = `${serverUrl}/${head.repo.full_name}/blob/${head.sha}/${path}#L${finding.line}`;
  return `<a href="${href}">${label}</a>`;
}

async function writeSummary(core, findings, serverUrl, head) {
  const summary = core.summary.addHeading("ActionDelta");

  if (findings.length === 0) {
    summary.addRaw("No new risks found in the changed GitHub Actions workflows.");
  } else {
    summary.addRaw(`Found **${findings.length} new risk(s)** in changed workflows.`);
    summary.addTable([
      [
        { data: "Severity", header: true },
        { data: "Finding", header: true },
        { data: "Location", header: true },
        { data: "Why it matters", header: true },
      ],
      ...findings.map((finding) => [
        escapeMarkdownCell(finding.severity),
        escapeMarkdownCell(finding.code),
        locationLink(serverUrl, head, finding),
        escapeMarkdownCell(finding.message),
      ]),
    ]);
  }

  summary.addRaw(
    "\nActionDelta reports configuration risks for human review; findings are not proof of exploitability.",
  );
  await summary.write();
}

function writeOutputs(core, findings) {
  // Keep internal fields such as fingerprints out of the public output schema.
  const entries = findings.map(({ code, severity, file, line, subject, message }) => ({
    code, severity, file, line, subject, message,
  }));
  core.setOutput("findings-count", String(entries.length));
  core.setOutput("findings-json", JSON.stringify(entries));
}

async function run({ core, github, context }) {
  const pullRequest = context.payload.pull_request;
  if (context.eventName !== "pull_request" || !pullRequest) {
    writeOutputs(core, []);
    core.info("ActionDelta only analyzes pull_request events.");
    return;
  }

  const failOnFindings = core.getBooleanInput("fail-on-findings");
  const token = core.getInput("github-token", { required: true });
  const client = github.getOctokit(token);
  const changes = await getWorkflowChanges(client, context, pullRequest);
  const findings = analyzeChanges(changes);
  writeOutputs(core, findings);

  for (const finding of findings) {
    core.warning(
      `${finding.code}: ${finding.message}`,
      {
        file: finding.file,
        startLine: finding.line,
        title: finding.severity,
      },
    );
  }

  await writeSummary(core, findings, context.serverUrl || "https://github.com", pullRequest.head);
  if (failOnFindings && findings.length > 0) {
    core.setFailed(`ActionDelta found ${findings.length} newly introduced risk(s).`);
    return;
  }

  core.info(`ActionDelta reported ${findings.length} newly introduced risk(s).`);
}

export {
  getWorkflowChanges,
  run,
};
