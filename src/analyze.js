"use strict";

import { LineCounter, parseDocument } from "yaml";

const WORKFLOW_PATH = /^\.github\/workflows\/[^/]+\.ya?ml$/i;
const FULL_COMMIT_SHA = /^[0-9a-f]{40}$/i;

function isWorkflowPath(path) {
  return WORKFLOW_PATH.test(path);
}

function parseWorkflow(source, file) {
  const lineCounter = new LineCounter();
  const document = parseDocument(source, {
    lineCounter,
    prettyErrors: false,
  });

  if (document.errors.length > 0) {
    throw new Error(`${file}: ${document.errors[0].message}`);
  }

  let workflow;
  try {
    workflow = document.toJS();
  } catch (error) {
    throw new Error(`${file}: could not read YAML: ${error.message}`);
  }

  if (!workflow || typeof workflow !== "object" || Array.isArray(workflow)) {
    throw new Error(`${file}: workflow must be a YAML mapping`);
  }

  return {
    document,
    lineCounter,
    workflow,
  };
}

function findingLine(document, lineCounter, path) {
  const node = document.getIn(path, true);
  if (!node || !node.range) return 1;
  return lineCounter.linePos(node.range[0]).line;
}

function analyzeWorkflow(source, file) {
  const { document, lineCounter, workflow } = parseWorkflow(source, file);
  const findings = [];

  function addFinding(code, severity, subject, message, path) {
    findings.push({
      code,
      severity,
      file,
      line: findingLine(document, lineCounter, path),
      subject,
      message,
      fingerprint: `${code}:${file}:${subject}`,
    });
  }

  function inspectPermissions(permissions, path) {
    if (permissions === "write-all") {
      addFinding(
        "permissions.write-all",
        "high",
        path.join("."),
        "This grants write access across all permission scopes. Prefer explicit, job-level permissions.",
        path,
      );
      return;
    }

    if (!permissions || typeof permissions !== "object" || Array.isArray(permissions)) {
      return;
    }

    for (const [scope, access] of Object.entries(permissions)) {
      if (typeof access === "string" && access.toLowerCase() === "write") {
        const subject = [...path, scope].join(".");
        addFinding(
          "permissions.write",
          "medium",
          subject,
          `This grants write access to the "${scope}" permission scope. Confirm it is required and limited to the job that needs it.`,
          [...path, scope],
        );
      }
    }
  }

  function inspectSecrets(secrets, path) {
    if (secrets === "inherit") {
      addFinding(
        "secrets.inherit",
        "high",
        path.join("."),
        "This passes all of the caller's secrets to the called workflow. Pass only the secrets it needs with an explicit mapping.",
        path,
      );
    }
  }

  inspectPermissions(workflow.permissions, ["permissions"]);
  if (workflow.jobs && typeof workflow.jobs === "object" && !Array.isArray(workflow.jobs)) {
    for (const [jobName, job] of Object.entries(workflow.jobs)) {
      if (job && typeof job === "object" && !Array.isArray(job)) {
        inspectPermissions(job.permissions, ["jobs", jobName, "permissions"]);
        inspectSecrets(job.secrets, ["jobs", jobName, "secrets"]);
      }
    }
  }

  const triggers = workflow.on;
  const triggerNames =
    typeof triggers === "string"
      ? [triggers]
      : Array.isArray(triggers)
        ? triggers
        : triggers && typeof triggers === "object"
          ? Object.keys(triggers)
          : [];

  if (triggerNames.includes("pull_request_target")) {
    const triggerPath =
      triggers && typeof triggers === "object" && !Array.isArray(triggers)
        ? ["on", "pull_request_target"]
        : ["on"];
    addFinding(
      "trigger.pull-request-target",
      "high",
      "pull_request_target",
      "This trigger runs with access to the base repository context. Review token permissions and avoid executing untrusted pull request code.",
      triggerPath,
    );
  }

  function inspectUses(value, path) {
    if (typeof value !== "string" || value.startsWith("./") || value.startsWith("docker://")) {
      return;
    }

    const separator = value.lastIndexOf("@");
    const ref = separator === -1 ? "" : value.slice(separator + 1);
    if (!FULL_COMMIT_SHA.test(ref)) {
      const location = path.slice(0, -1).join(".");
      addFinding(
        "action.mutable-ref",
        "medium",
        `${location}:${value}`,
        `This action or reusable workflow is not pinned to a full commit SHA. A tag or branch can move without a workflow change.`,
        path,
      );
    }
  }

  const visited = new WeakSet();
  function walk(value, path = []) {
    if (Array.isArray(value)) {
      if (visited.has(value)) return;
      visited.add(value);
      value.forEach((item, index) => walk(item, [...path, index]));
      return;
    }
    if (!value || typeof value !== "object") return;
    if (visited.has(value)) return;
    visited.add(value);

    for (const [key, child] of Object.entries(value)) {
      const childPath = [...path, key];
      if (key === "uses") inspectUses(child, childPath);
      walk(child, childPath);
    }
  }

  walk(workflow);
  return findings;
}

function analyzeChanges(changes) {
  const newFindings = [];

  for (const change of changes) {
    if (!isWorkflowPath(change.filename)) continue;

    const baseFindings = change.baseSource
      ? analyzeWorkflow(change.baseSource, change.filename)
      : [];
    const headFindings = change.headSource
      ? analyzeWorkflow(change.headSource, change.filename)
      : [];
    const existing = new Set(baseFindings.map((finding) => finding.fingerprint));

    for (const finding of headFindings) {
      if (!existing.has(finding.fingerprint)) newFindings.push(finding);
    }
  }

  return newFindings.sort((a, b) => {
    return a.file.localeCompare(b.file) || a.line - b.line || a.code.localeCompare(b.code);
  });
}

export {
  analyzeChanges,
  analyzeWorkflow,
  isWorkflowPath,
};
