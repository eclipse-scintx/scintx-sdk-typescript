// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import { isDeepStrictEqual } from "node:util";
import { checkArtifact } from "./artifact.js";
import { ProtocolError } from "./errors.js";
import {
  isPolicyReport,
  type PolicyReport as WirePolicyReport,
} from "./generated-models.js";
import type { PolicyRef, PolicyReport } from "./policy.js";
import type { Submission } from "./submission.js";
import { nonempty, snapshotInput } from "./wire-model.js";

type Fields = Record<string, unknown>;

/** Validate a policy report, for example one saved by the registry, for the given submission. */
export function parsePolicyReport(value: unknown, submissionId: string): PolicyReport {
  return decodePolicyReport(snapshotInput(value), submissionId);
}

export function decodePolicyReport(value: unknown, id: string): WirePolicyReport {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (value as Fields).submissionId !== id
  )
    throw new ProtocolError(
      "Gateway returned a policy report for a different submission",
    );
  if ((value as Fields).schemaVersion !== "1")
    throw new ProtocolError(
      "Unsupported policy report schemaVersion: " + (value as Fields).schemaVersion,
    );
  if (!isPolicyReport(value))
    throw new ProtocolError("Invalid gateway policy report fields");
  checkPolicyFields(value);
  return value;
}

export function checkPolicyFields(report: WirePolicyReport) {
  if (
    ![report.id, report.policy.id, report.policy.version].every(nonempty) ||
    (report.aggregateReportId !== undefined && !nonempty(report.aggregateReportId))
  )
    throw new ProtocolError("Invalid gateway policy identity");
  checkArtifact(report.artifact);
  for (const rule of [...report.violations, ...report.annotations]) {
    if (!nonempty(rule.id)) throw new ProtocolError("Invalid policy rule ID");
    for (const match of rule.matches) checkArtifact(match.artifact);
  }
}

export function checkPolicyRef(policy: PolicyRef) {
  if (!nonempty(policy.id) || !nonempty(policy.version))
    throw new ProtocolError("Invalid submission policy");
}

export function checkPolicySummary(value: Submission, policy: PolicyReport) {
  if (policy.submissionId !== value.id)
    throw new ProtocolError("Policy report belongs to another submission");
  if (
    value.aggregateReport &&
    policy.aggregateReportId !== undefined &&
    policy.aggregateReportId !== value.aggregateReport.id
  )
    throw new ProtocolError("Policy report references a different aggregate report");
  for (const key of ["policyVerdict", "evidenceStatus"]) {
    if (Object.hasOwn(value, key) && value[key] !== policy[key])
      throw new ProtocolError("Policy report disagrees with " + key);
  }
}

export function checkFetchedPolicy(submission: Submission, report: PolicyReport) {
  checkPolicySummary(submission, report);
  if (submission.policyReport && !isDeepStrictEqual(submission.policyReport, report))
    throw new ProtocolError("Stored policy report differs from terminal snapshot");
}
