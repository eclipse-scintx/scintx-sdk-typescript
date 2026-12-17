// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import type { ArtifactInput } from "./artifact.js";
import * as constants from "./constants.js";
import {
  abortError,
  PolicyReportPendingError,
  PollTimeoutError,
  HttpStatusError,
  withSubmission,
} from "./errors.js";
import type { GatewayHttp } from "./gateway-http.js";
import { retryAfterDelay } from "./gateway-json.js";
import {
  checkCompletionHandler,
  directRequest,
  type CallOptions,
  type CompletionOptions,
  type RequestOptions,
  type WaitOptions,
} from "./options.js";
import type { PolicyReport } from "./policy.js";
import { checkFetchedPolicy } from "./policy-validation.js";
import { pollSubmission, checkCancellation } from "./polling.js";
import type { AggregateReport } from "./reports.js";
import { isTerminalStatus, type Submission } from "./submission.js";
import { decodeSubmission } from "./submission-validation.js";

export class Submissions {
  /** @internal */
  constructor(private readonly http: GatewayHttp) {}
  /** Send exactly one POST. An unusable receipt raises `AmbiguousSubmissionError` and is never retried. */
  async create(artifact: ArtifactInput, options: CallOptions = {}) {
    const { snapshot, location } = await this.http.createSubmission(
      artifact,
      directRequest(options),
    );
    return new SubmissionHandle(this.http, snapshot.id, snapshot, location);
  }
  /** Bind a saved ID without network traffic. */
  get(id: string) {
    return new SubmissionHandle(this.http, id);
  }
}

/**
 * A reusable reference to one gateway submission. Holds no polling thread or
 * job state: persist `id` and rebuild a handle with `submissions.get(id)` in
 * any process.
 */
export class SubmissionHandle {
  readonly #receipt: Submission | undefined;

  /** @internal Use client.submissions.create or client.submissions.get. */
  constructor(
    private readonly http: GatewayHttp,
    readonly id: string,
    /** Original creation receipt, or undefined for a handle bound with get(id). */
    readonly acceptedSnapshot?: Submission,
    /** Optional response metadata. The SDK always uses the receipt body ID. */
    readonly location: string | null = null,
  ) {
    if (typeof id !== "string" || !id.trim() || id === "." || id === "..")
      throw new TypeError("Invalid submission ID");
    if (acceptedSnapshot && acceptedSnapshot.id !== id)
      throw new TypeError("Receipt ID mismatch");
    // Keep the validated receipt separate from caller-owned snapshots.
    this.#receipt = structuredClone(acceptedSnapshot);
  }
  async #read<T>(
    options: CallOptions,
    operation: (request: RequestOptions) => Promise<T>,
  ): Promise<T> {
    const request = directRequest(options);
    try {
      const value = await operation(request);
      request.signal?.throwIfAborted();
      return value;
    } catch (cause) {
      this.#readFailure(cause, request.signal);
    }
  }
  #readFailure(cause: unknown, signal?: AbortSignal): never {
    const error =
      signal?.aborted && Object.is(cause, signal.reason) ? abortError(cause) : cause;
    if (!(error instanceof Error)) throw error;
    if (this.#receipt) throw withSubmission(error, structuredClone(this.#receipt));
    throw Object.assign(error, { submissionId: this.id });
  }
  /** One status read. Invokes `onComplete` only when the snapshot is terminal. */
  async fetch({
    onComplete,
    ...options
  }: CallOptions & CompletionOptions = {}): Promise<Submission> {
    checkCompletionHandler(onComplete);
    const snapshot = await this.#read(options, (request) =>
      this.http.getSubmission(this.id, request),
    );
    if (isTerminalStatus(snapshot.status)) await onComplete?.(snapshot);
    return snapshot;
  }
  /** Poll within one deadline until terminal, then invoke `onComplete` and return the snapshot. */
  waitForCompletion(options: WaitOptions = {}) {
    return wait(
      this.http,
      async (o) =>
        this.#receipt
          ? decodeSubmission(structuredClone(this.#receipt), this.id)
          : this.http.getSubmission(this.id, o),
      options,
      (cause, expired) =>
        this.#readFailure(
          expired ? new PollTimeoutError(this.id, { cause }) : cause,
          options.signal,
        ),
    );
  }
  /** Fetch stored provider selection and evidence. A pending report returns an HTTP 409 HttpStatusError. */
  fetchAggregateReport(options: CallOptions = {}): Promise<AggregateReport> {
    return this.#read(options, (request) =>
      this.http.getAggregateReport(this.id, request),
    );
  }
  /**
   * Read the gateway's policy report for this submission. Rejects with
   * `PolicyReportPendingError` before the submission is terminal. A terminal
   * snapshot carries the same report as `policyReport`.
   */
  fetchPolicyReport(options: CallOptions = {}): Promise<PolicyReport> {
    return this.#read(options, async (request) => {
      const report = await readPolicyReport(this.http, this.id, request);
      if (this.#receipt) checkFetchedPolicy(this.#receipt, report);
      return report;
    });
  }
}

export async function wait(
  http: GatewayHttp,
  first: (o: RequestOptions) => Promise<Submission>,
  { onComplete, ...options }: WaitOptions,
  onInitialFailure?: (cause: unknown, expired: boolean) => never,
): Promise<Submission> {
  checkCompletionHandler(onComplete);
  const snapshot = await pollSubmission(
    options,
    first,
    (id, o) => http.getSubmission(id, o),
    isTerminalStatus,
    (snapshot) => snapshot,
    onInitialFailure,
  );
  checkCancellation(options.signal, snapshot);
  await onComplete?.(snapshot);
  return snapshot;
}

export async function readPolicyReport(
  http: GatewayHttp,
  id: string,
  options: RequestOptions,
): Promise<PolicyReport> {
  try {
    return await http.getPolicyReport(id, options);
  } catch (error) {
    if (
      error instanceof HttpStatusError &&
      error.status === constants.POLICY_PENDING_STATUS
    )
      throw new PolicyReportPendingError(
        id,
        retryAfterDelay(error.retryAfter) ?? constants.DEFAULT_PENDING_RETRY_MS,
        { cause: error },
      );
    throw error;
  }
}
