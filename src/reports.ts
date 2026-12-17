// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import type { Artifact } from "./artifact.js";
import type { Finding } from "./evidence.js";
import type { PolicyRef } from "./policy.js";

type Fields = Record<string, unknown>;

export type CapabilityStatus =
  | "completed"
  | "partial"
  | "undetermined"
  | "errored"
  | (string & {});
export type CheckStatus = "evaluated" | "not_evaluated" | "errored" | (string & {});
export interface CheckError {
  code: string;
  message: string;
  retryable: boolean;
}
export interface CheckReport extends Fields {
  status: CheckStatus;
  findings: Finding[];
  error?: CheckError;
}

export interface CapabilityReport extends Fields {
  status: CapabilityStatus;
  checks: Record<string, CheckReport>;
}
export interface ProviderReport extends Fields {
  schemaVersion: string;
  id: string;
  provider: string;
  providerRunId: string;
  adapterVersion: string;
  providerVerdict?: string | null;
  responseMetadata?: Fields;
  rawEvidenceRef?: string;
  capabilities: Record<string, CapabilityReport>;
}
/** Provider selection, runs and evidence captured for a terminal submission. */
export interface AggregateReport extends Fields {
  schemaVersion: string;
  id: string;
  submission: { id: string; acceptedAt: string };
  artifact: Artifact;
  gateway: {
    instanceId: string;
    version: string;
    configuration: { revision: string; snapshotRef: string };
  };
  policy: PolicyRef & { capabilities: string[]; evaluationDeadlineMs: number };
  providers: {
    slug: string;
    adapterVersion: string;
    available: boolean;
    eligible: boolean;
    selected: boolean;
    matched_capabilities: string[];
    reasons: string[];
    providerRunId?: string;
  }[];
  providerRuns: {
    id: string;
    provider: string;
    status: string;
    startedAt: string;
    completedAt: string | null;
    durationMs: number;
    reportId: string | null;
    error?: CheckError;
  }[];
  providerReports: ProviderReport[];
}
export interface ProviderSummary extends Fields {
  selected: number;
  completed: number;
  partial: number;
  undetermined: number;
  errored: number;
}
