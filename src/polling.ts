// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import * as constants from "./constants.js";
import {
  abortError,
  PollTimeoutError,
  RequestTimeoutError,
  UnsupportedStateError,
  withSubmission,
} from "./errors.js";
import {
  MAX_TIMER_MS,
  directRequest,
  sleep,
  type PollWaitOptions,
  type RequestOptions,
} from "./options.js";
import type { Submission } from "./submission.js";

export function checkCancellation(
  signal: AbortSignal | undefined,
  submission: Submission,
) {
  if (signal?.aborted) throw withSubmission(abortError(signal.reason), submission);
}

function pollingBudget(options: PollWaitOptions) {
  const budget = options.deadlineMs ?? constants.DEFAULT_DEADLINE_MS;
  const interval = options.pollMs ?? constants.DEFAULT_POLL_INTERVAL_MS;
  if (
    !Number.isFinite(budget) ||
    !Number.isFinite(interval) ||
    budget <= 0 ||
    budget > MAX_TIMER_MS ||
    interval <= 0
  )
    throw new RangeError("Positive finite polling bounds required");
  const deadlineAt = performance.now() + budget;
  const deadline = AbortSignal.timeout(Math.ceil(budget));
  const signal = options.signal
    ? AbortSignal.any([options.signal, deadline])
    : deadline;
  return {
    deadlineAt,
    deadline,
    signal,
    firstInterval: Math.min(interval, constants.MAX_POLL_INTERVAL_MS),
  };
}

/** Keep the first observation, status reads and any gateway evidence reads within one budget. */
export async function pollSubmission<S extends Submission, T>(
  options: PollWaitOptions,
  start: (o: RequestOptions) => Promise<S>,
  read: (id: string, o: RequestOptions) => Promise<S>,
  isTerminal: (status: string) => boolean,
  finish: (snapshot: S, o: RequestOptions) => T | Promise<T>,
  onInitialFailure?: (cause: unknown, expired: boolean) => never,
): Promise<T> {
  const { deadlineAt, deadline, signal, firstInterval } = pollingBudget(options);
  // Keep the caller's cancellation distinct from the workflow timer in transport.
  const request = { ...directRequest(options), deadlineAt, deadline };
  function checkBudget() {
    signal.throwIfAborted();
    // Synchronous decoding can run past the deadline before the timer fires.
    if (performance.now() >= deadlineAt)
      throw new DOMException("Assessment deadline exceeded", "TimeoutError");
  }
  function initialFailure(error: unknown, expired: boolean): never {
    // Caller cancellation can itself have a TimeoutError as its reason.
    if (options.signal?.aborted && Object.is(error, options.signal.reason))
      error = abortError(error);
    const timedOut = expired && !options.signal?.aborted;
    onInitialFailure?.(error, timedOut);
    // A timeout after dispatch is already an AmbiguousSubmissionError.
    if (timedOut && error instanceof DOMException && error.name === "TimeoutError")
      throw new PollTimeoutError(undefined, { cause: error });
    throw error;
  }
  let interval = firstInterval;
  let submission: S | undefined;
  try {
    checkBudget();
    submission = await start(request);
    checkBudget();
    while (!isTerminal(submission.status)) {
      if (submission.status !== "accepted" && submission.status !== "running")
        throw new UnsupportedStateError(submission);
      await sleep(interval, signal);
      submission = await read(submission.id, request);
      checkBudget();
      interval = Math.min(
        constants.MAX_POLL_INTERVAL_MS,
        interval * constants.POLL_MULTIPLIER,
      );
    }
    const result = await finish(submission, request);
    checkBudget();
    return result;
  } catch (error) {
    // The transport already chose the earlier budget. A late wake-up cannot change it.
    const expired =
      !(error instanceof RequestTimeoutError) &&
      (deadline.aborted || performance.now() >= deadlineAt);
    if (!submission) initialFailure(error, expired);
    checkCancellation(options.signal, submission);
    if (expired)
      throw withSubmission(
        new PollTimeoutError(submission, { cause: error }),
        submission,
      );
    throw withSubmission(
      error instanceof Error
        ? error
        : new Error("SCINTX assessment failed", { cause: error }),
      submission,
    );
  }
}
