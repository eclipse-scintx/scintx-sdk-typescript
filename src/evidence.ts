// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import type { Artifact } from "./artifact.js";
import type {
  CapabilityStatus,
  CheckError,
  CheckReport,
  CheckStatus,
  ProviderReport,
} from "./reports.js";
import type { Submission } from "./submission.js";

type Fields = Record<string, unknown>;

/** Normalized finding severity. `unknown` and unfamiliar values never count as low. */
export type Severity =
  | "info"
  | "low"
  | "medium"
  | "high"
  | "critical"
  | "unknown"
  | (string & {});

export interface Finding extends Fields {
  id: string;
  type: string;
  severity: Severity;
  title: string;
  description?: string;
  artifact?: Artifact;
  identifiers?: string[];
  metadata?: Fields;
}

const SEVERITY_RANK = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
} as const;

/** True for the five ordered severities; `unknown` and unfamiliar values are false. */
export function isKnownSeverity(
  severity: string,
): severity is keyof typeof SEVERITY_RANK {
  return Object.hasOwn(SEVERITY_RANK, severity);
}

/**
 * True when `severity` is known and at least `threshold`. An unknown or
 * unfamiliar severity is never "at least" anything, so callers must treat it
 * as inconclusive evidence rather than as low.
 */
export function severityAtLeast(severity: string, threshold: Severity): boolean {
  if (!isKnownSeverity(severity) || !isKnownSeverity(threshold)) return false;
  return SEVERITY_RANK[severity] >= SEVERITY_RANK[threshold];
}

/** Only evaluated checks contribute to aggregate findings. */
export function isEvaluated(check: CheckReport): boolean {
  return check.status === "evaluated";
}

/** One provider check with the provider run that produced it. */
export interface AttributedCheck {
  provider: string;
  providerRunId: string;
  capability: string;
  capabilityStatus: CapabilityStatus;
  name: string;
  status: CheckStatus;
  findings: Finding[];
  error?: CheckError;
  /** Only an evaluated check establishes its findings, including an empty list. */
  isEvaluated: boolean;
}

/** One finding with the check that reported it. Two providers reporting one advisory stay separate. */
export interface AttributedFinding {
  check: AttributedCheck;
  finding: Finding;
}

/**
 * Read-only queries over one gateway snapshot. Use `evidence(snapshot)` on a
 * returned submission or in an `onComplete` callback. The original document
 * remains available for storage.
 */
export class SubmissionEvidence {
  constructor(readonly submission: Submission) {}

  get reports(): readonly ProviderReport[] {
    return this.submission.reports ?? [];
  }

  reportsFor(provider: string): ProviderReport[] {
    return this.reports.filter((report) => report.provider === provider);
  }

  checks(): AttributedCheck[] {
    const out: AttributedCheck[] = [];
    for (const report of this.reports)
      for (const [capability, cap] of Object.entries(report.capabilities ?? {}))
        for (const [name, check] of Object.entries(cap.checks ?? {}))
          out.push({
            provider: report.provider,
            providerRunId: report.providerRunId,
            capability,
            capabilityStatus: cap.status,
            name,
            status: check.status,
            ...(check.error ? { error: check.error } : {}),
            findings: check.findings,
            isEvaluated: isEvaluated(check),
          });
    return out;
  }

  /** Findings from evaluated checks only, each attributed to its provider run. */
  findings(): AttributedFinding[] {
    return this.checks()
      .filter((check) => check.isEvaluated)
      .flatMap((check) => check.findings.map((finding) => ({ check, finding })));
  }

  hasEvaluatedCheck(provider: string, capability: string, name: string): boolean {
    return this.checks().some(
      (c) =>
        c.provider === provider &&
        c.capability === capability &&
        c.name === name &&
        c.isEvaluated,
    );
  }

  /**
   * True only for a `completed` submission with at least one report, where
   * every reported capability completed and every check was evaluated. A
   * partial submission keeps its findings but never has complete coverage.
   */
  hasCompleteCoverage(): boolean {
    if (this.submission.status !== "completed" || this.reports.length === 0)
      return false;
    return this.reports.every((report) => {
      const caps = Object.values(report.capabilities ?? {});
      return (
        caps.length > 0 &&
        caps.every(
          (cap) =>
            cap.status === "completed" &&
            Object.values(cap.checks ?? {}).length > 0 &&
            Object.values(cap.checks).every((c) => c.status === "evaluated"),
        )
      );
    });
  }

  /** Whether any evaluated finding has a known severity at or above `threshold`. */
  hasFindingAtLeast(threshold: Severity): boolean {
    return this.findings().some(({ finding }) =>
      severityAtLeast(finding.severity, threshold),
    );
  }

  /** The highest known severity among evaluated findings, or `undefined`. */
  highestSeverity(): Severity | undefined {
    let best: keyof typeof SEVERITY_RANK | undefined;
    for (const { finding } of this.findings())
      if (
        isKnownSeverity(finding.severity) &&
        (best === undefined || SEVERITY_RANK[finding.severity] > SEVERITY_RANK[best])
      )
        best = finding.severity;
    return best;
  }
}

/** Wrap a snapshot for evidence queries. */
export function evidence(submission: Submission): SubmissionEvidence {
  return new SubmissionEvidence(submission);
}
