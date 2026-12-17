// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import type { Artifact } from "./artifact.js";
import type {
  EvidenceStatus,
  PolicyRef,
  PolicyReport,
  PolicyVerdict,
} from "./policy.js";
import type { AggregateReport, ProviderReport, ProviderSummary } from "./reports.js";

type Fields = Record<string, unknown>;

/** Lifecycle states on the pinned gateway. Unfamiliar future values stay readable as strings. */
export type SubmissionStatus =
  | "accepted"
  | "running"
  | "completed"
  | "partial"
  | "failed"
  | (string & {});
export type TerminalStatus = "completed" | "partial" | "failed";

export interface Submission extends Fields {
  schemaVersion: string;
  id: string;
  status: SubmissionStatus;
  reason?: string;
  policy?: PolicyRef;
  providerSummary?: ProviderSummary;
  policyVerdict?: PolicyVerdict;
  evidenceStatus?: EvidenceStatus;
  acceptedAt: string;
  artifact: Artifact;
  attempts?: number;
  interruptions?: number;
  completedAt?: string;
  reports?: ProviderReport[];
  aggregateReport?: AggregateReport;
  /** The stored policy report a terminal submission embeds. */
  policyReport?: PolicyReport;
  error?: string;
}
export function isTerminalStatus(status: string): status is TerminalStatus {
  return status === "completed" || status === "partial" || status === "failed";
}
