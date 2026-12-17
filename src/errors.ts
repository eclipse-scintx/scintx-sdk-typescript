// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import type { Submission } from "./submission.js";

/** Catch gateway failures separately from request timeouts and caller cancellation. */
export class GatewayError extends Error {
  override name = "GatewayError";
}

export class HttpStatusError extends GatewayError {
  override name = "HttpStatusError";
  declare readonly submissionId?: string;
  declare readonly submission?: Submission;

  constructor(
    readonly status: number,
    readonly problem: Record<string, unknown>,
    readonly method: string,
    readonly path: string,
    readonly retryAfter: string | null,
  ) {
    super(`SCINTX ${method} ${path}: HTTP ${status}`);
  }
}

export class TransportError extends GatewayError {
  override name = "TransportError";
  declare readonly submissionId?: string;
  declare readonly submission?: Submission;
}

export class ProtocolError extends GatewayError {
  override name = "ProtocolError";
  declare readonly submissionId?: string;
  declare readonly submission?: Submission;
}

export class RequestTimeoutError extends Error {
  override name = "RequestTimeoutError";
  declare readonly submissionId?: string;
  declare readonly submission?: Submission;
}

/** The SDK could not read the caller's upload source. */
export class UploadSourceError extends Error {
  override name = "UploadSourceError";

  constructor(cause: unknown) {
    super("Failed to read the upload source", { cause });
  }
}

export class AmbiguousSubmissionError extends GatewayError {
  override name = "AmbiguousSubmissionError";

  constructor(cause?: unknown) {
    super("The gateway may have accepted the submission", { cause });
  }
}

export class UnsupportedStateError<
  S extends { id: string; status: string } = Submission,
> extends GatewayError {
  override name = "UnsupportedStateError";
  readonly submissionId: string;

  constructor(public submission: S) {
    super(`Unknown submission state: ${submission.status}`);
    this.submissionId = submission.id;
  }
}

export class PollTimeoutError<
  S extends { id: string; status: string } = Submission,
> extends GatewayError {
  override name = "PollTimeoutError";
  /** Absent only if an assessment expired before dispatching its POST. */
  declare readonly submissionId?: string;
  /** Absent until a receipt or status response has been validated. */
  declare readonly submission?: S;

  constructor(submissionId: string | undefined, options?: ErrorOptions);
  constructor(submission: S, options?: ErrorOptions);
  constructor(observation: S | string | undefined, options?: ErrorOptions) {
    super("SCINTX assessment deadline exceeded", options);
    if (observation === undefined) return;
    this.submissionId = typeof observation === "string" ? observation : observation.id;
    if (typeof observation !== "string") this.submission = observation;
  }
}

/** The submission exists but is not terminal yet. Retry after `retryAfterMs`. */
export class PolicyReportPendingError extends GatewayError {
  override name = "PolicyReportPendingError";
  declare readonly submission?: Submission;

  constructor(
    readonly submissionId: string,
    readonly retryAfterMs: number,
    options?: ErrorOptions,
  ) {
    super(`Policy report for ${submissionId} is not ready`, options);
  }
}

const observed = new WeakSet<Error>();

/** Keep caller-owned abort reasons intact, even when the reason is itself an SDK error. */
export function abortError(cause: unknown) {
  const error = new Error("SCINTX call cancelled", { cause });
  error.name = "AbortError";
  return error;
}

/** Narrow a caught SDK error to the last validated snapshot for safe recovery. */
export function hasSubmission(
  error: unknown,
): error is Error & { submissionId: string; submission: Submission } {
  return error instanceof Error && observed.has(error);
}

export function withSubmission(error: Error, submission: Submission) {
  // Preserve class identity, HTTP details and the lower-level cause.
  observed.add(error);
  return Object.assign(error, { submissionId: submission.id, submission });
}
