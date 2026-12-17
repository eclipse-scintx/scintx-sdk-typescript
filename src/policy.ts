// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import type { Artifact } from "./artifact.js";

type Fields = Record<string, unknown>;

/** The policy outcome. Unfamiliar values are kept as strings. */
export type PolicyVerdict = "satisfied" | "violated" | "undetermined" | (string & {});
/**
 * How much provider evidence the evaluation had. `unavailable` means no check was
 * evaluated, so the verdict does not rest on scan results.
 */
export type EvidenceStatus = "complete" | "partial" | "unavailable" | (string & {});
export type EvaluationStatus = "completed" | "failed" | (string & {});
export type RuleEvidenceType = "finding" | "providerRun" | "provider" | (string & {});

/** The policy ID and version pinned on the submission. */
export interface PolicyRef extends Fields {
  id: string;
  version: string;
}
/** One provider finding, run or provider that a rule match cites. */
export interface RuleEvidence extends Fields {
  type: RuleEvidenceType;
  provider: string;
  capability?: string;
  check?: string;
  providerRunId?: string;
  providerReportId?: string;
  findingId?: string;
  /** The cited capability status, for provider-run evidence. */
  status?: string;
  errorCode?: string;
}
export interface RuleMatch extends Fields {
  artifact: Artifact;
  dependencyPath?: string[];
  evidence: RuleEvidence[];
}
/** A violation or annotation rule from the policy, with what triggered it. */
export interface TriggeredRule extends Fields {
  /** The rule ID from the policy, such as `known-malware` or `needs-review`. */
  id: string;
  description?: string;
  matches: RuleMatch[];
}
/**
 * The gateway's stored policy evaluation of one terminal submission. The gateway
 * does not choose a registry action: map the verdict, evidence status and rule IDs
 * to your own procedure.
 */
export interface PolicyReport extends Fields {
  schemaVersion: string;
  id: string;
  submissionId: string;
  aggregateReportId?: string;
  policy: PolicyRef;
  artifact: Artifact;
  evaluationStatus: EvaluationStatus;
  evidenceStatus: EvidenceStatus;
  policyVerdict: PolicyVerdict;
  /** Violation rules the available evidence could not decide. */
  unresolvedRules?: string[];
  violations: TriggeredRule[];
  annotations: TriggeredRule[];
}

export function hasViolation(report: PolicyReport, ruleId: string): boolean {
  return report.violations.some((rule) => rule.id === ruleId);
}

export function hasAnnotation(report: PolicyReport, ruleId: string): boolean {
  return report.annotations.some((rule) => rule.id === ruleId);
}
