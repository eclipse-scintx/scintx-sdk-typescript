// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import { checkArtifact } from "./artifact.js";
import { ProtocolError } from "./errors.js";
import {
  isAggregateReport,
  isHealthProbe,
  isReadyProbe,
  isSubmission,
  type AggregateReport as WireAggregateReport,
  type Submission as WireSubmission,
} from "./generated-models.js";
import {
  checkPolicyFields,
  checkPolicyRef,
  checkPolicySummary,
} from "./policy-validation.js";
import type { AggregateReport, ProviderReport } from "./reports.js";
import { isTerminalStatus, type Submission } from "./submission.js";
import { nonempty, object, snapshotInput } from "./wire-model.js";

const timestampPattern =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:(?:0\d|1[0-7]):[0-5]\d|18:00))$/i;

const reasonStates = new Map([
  ["all_providers_completed", "completed"],
  ["partial_provider_failure", "partial"],
  ["all_providers_failed", "failed"],
  ["unsupported_artifact", "failed"],
  ["no_providers_configured", "failed"],
  ["execution_timeout", "failed"],
  ["max_attempts_exceeded", "failed"],
  ["internal_error", "failed"],
]);

const terminalFields = [
  "reason",
  "completedAt",
  "providerSummary",
  "evidenceStatus",
  "policyVerdict",
  "aggregateReport",
  "policyReport",
  "error",
];

export function decodeHealthProbe(value: unknown) {
  if (!isHealthProbe(value)) throw new ProtocolError("Invalid gateway health response");
  return value;
}
export function decodeReadyProbe(value: unknown) {
  if (!isReadyProbe(value))
    throw new ProtocolError("Invalid gateway readiness response");
  return value;
}

function validTimestamp(value: unknown): boolean {
  if (typeof value !== "string" || !timestampPattern.test(value)) return false;
  // Check the local calendar date before applying any offset. Date normalizes
  // impossible days such as February 30 into the following month.
  const date = value.slice(0, 10);
  if (date.startsWith("0000-")) return false;
  const midnight = new Date(date + "T00:00:00Z");
  return (
    Number.isFinite(midnight.getTime()) && midnight.toISOString().slice(0, 10) === date
  );
}

// Generated guards validate the wire types before these checks run.
function checkProviderReport(report: ProviderReport) {
  if (
    ![report.id, report.provider, report.providerRunId, report.adapterVersion].every(
      nonempty,
    )
  )
    throw new ProtocolError("Invalid gateway provider identity");
  for (const capability of Object.values(report.capabilities)) {
    if (!nonempty(capability.status))
      throw new ProtocolError("Empty capability status");
    for (const check of Object.values(capability.checks)) {
      if (!nonempty(check.status)) throw new ProtocolError("Empty check status");
      if (
        check.error &&
        (!nonempty(check.error.code) || !nonempty(check.error.message))
      )
        throw new ProtocolError("Invalid provider error");
      for (const { id, type, severity, title, artifact } of check.findings) {
        if (artifact) checkArtifact(artifact);
        if (![id, type, severity, title].every(nonempty))
          throw new ProtocolError("Invalid provider finding");
      }
    }
  }
}

function checkAggregate(report: AggregateReport, submissionId: string) {
  if (!nonempty(report.id) || report.submission.id !== submissionId)
    throw new ProtocolError("Invalid aggregate report ID or submission reference");
  checkArtifact(report.artifact);
  if (
    !nonempty(report.policy.id) ||
    !nonempty(report.policy.version) ||
    report.policy.evaluationDeadlineMs < 1 ||
    !report.policy.capabilities.length ||
    report.providerRuns.some((run) => run.durationMs < 0)
  )
    throw new ProtocolError("Invalid aggregate policy or provider run");
  report.providerReports.forEach(checkProviderReport);
}

/** Validate a saved aggregate report against its expected submission ID. */
export function parseAggregateReport(
  value: unknown,
  submissionId: string,
): AggregateReport {
  return decodeAggregateReport(snapshotInput(value), submissionId);
}

export function decodeAggregateReport(
  value: unknown,
  submissionId: string,
): WireAggregateReport {
  if (!isAggregateReport(value))
    throw new ProtocolError("Invalid gateway aggregate report fields");
  checkAggregate(value, submissionId);
  return value;
}

/** Validate a submission snapshot, for example one saved by the registry. */
export function parseSubmission(value: unknown): Submission {
  return decodeSubmission(snapshotInput(value));
}

function checkSubmissionIdentity(
  value: unknown,
  id?: string,
): asserts value is Record<string, unknown> {
  if (
    !object(value) ||
    !nonempty(value.id) ||
    value.id === "." ||
    value.id === ".." ||
    (id !== undefined && value.id !== id)
  )
    throw new ProtocolError("Gateway returned a missing or different submission ID");
  if (!nonempty(value.status))
    throw new ProtocolError("Gateway returned an invalid submission status");
  if (value.schemaVersion !== "1")
    throw new ProtocolError(
      "Unsupported gateway submission schemaVersion: " + value.schemaVersion,
    );
}

function checkLifecycle(submission: Submission) {
  const {
    status,
    reason,
    completedAt,
    error,
    attempts,
    interruptions,
    providerSummary,
  } = submission;
  if (
    (attempts ?? 0) < 0 ||
    (interruptions ?? 0) < 0 ||
    (providerSummary &&
      [
        providerSummary.selected,
        providerSummary.completed,
        providerSummary.partial,
        providerSummary.undetermined,
        providerSummary.errored,
      ].some((count) => count < 0))
  )
    throw new ProtocolError("Invalid submission counters");
  if (
    (status === "accepted" || status === "running") &&
    terminalFields.some((key) => Object.hasOwn(submission, key))
  )
    throw new ProtocolError("Active submission has terminal fields");
  if (!isTerminalStatus(status)) return;
  if (!completedAt || !nonempty(reason))
    throw new ProtocolError("Missing terminal timestamp or reason");
  const expected = reasonStates.get(reason);
  if (expected && expected !== status)
    throw new ProtocolError("Terminal reason disagrees with submission status");
  if (status === "failed" ? !nonempty(error) : error !== undefined)
    throw new ProtocolError("Invalid error for terminal submission status");
}

export function decodeSubmission(value: unknown, id?: string): WireSubmission {
  checkSubmissionIdentity(value, id);
  if (
    !validTimestamp(value.acceptedAt) ||
    (value.completedAt !== undefined && !validTimestamp(value.completedAt)) ||
    !object(value.artifact)
  )
    throw new ProtocolError("Invalid submission timestamp or artifact");
  if (!isSubmission(value))
    throw new ProtocolError("Invalid gateway submission fields");
  checkArtifact(value.artifact);
  checkLifecycle(value);
  if (value.policy) checkPolicyRef(value.policy);
  value.reports?.forEach(checkProviderReport);
  if (value.aggregateReport) checkAggregate(value.aggregateReport, value.id);
  if (value.policyReport) {
    checkPolicyFields(value.policyReport);
    checkPolicySummary(value, value.policyReport);
  }
  return value;
}
