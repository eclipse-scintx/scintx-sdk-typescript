// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
export {
  artifacts,
  type Artifact,
  type ArtifactInput,
  type ContentArtifact,
  type ContentMetadata,
  type Digest,
  type DigestArtifact,
  type NodeByteStream,
  type PurlArtifact,
} from "./artifact.js";
export { type Assessment, Assessments } from "./assessments.js";
export {
  AmbiguousSubmissionError,
  GatewayError,
  hasSubmission,
  HttpStatusError,
  PolicyReportPendingError,
  PollTimeoutError,
  ProtocolError,
  RequestTimeoutError,
  TransportError,
  UnsupportedStateError,
  UploadSourceError,
} from "./errors.js";
export {
  evidence,
  isEvaluated,
  isKnownSeverity,
  severityAtLeast,
  SubmissionEvidence,
  type AttributedCheck,
  type AttributedFinding,
  type Finding,
  type Severity,
} from "./evidence.js";
export { VERSION } from "./gateway-http.js";
export type { CallOptions, CompletionOptions, Config, WaitOptions } from "./options.js";
export {
  hasAnnotation,
  hasViolation,
  type EvaluationStatus,
  type EvidenceStatus,
  type PolicyRef,
  type PolicyReport,
  type PolicyVerdict,
  type RuleEvidence,
  type RuleEvidenceType,
  type RuleMatch,
  type TriggeredRule,
} from "./policy.js";
export { parsePolicyReport } from "./policy-validation.js";
export type {
  AggregateReport,
  CapabilityReport,
  CapabilityStatus,
  CheckError,
  CheckReport,
  CheckStatus,
  ProviderReport,
  ProviderSummary,
} from "./reports.js";
export { ScintxClient } from "./scintx-client.js";
export {
  isTerminalStatus,
  type Submission,
  type SubmissionStatus,
  type TerminalStatus,
} from "./submission.js";
export { parseAggregateReport, parseSubmission } from "./submission-validation.js";
export { SubmissionHandle, Submissions } from "./submissions.js";
