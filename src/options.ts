// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import type { Submission } from "./submission.js";

export interface Config {
  baseUrl: string;
  token?: string;
  /** Use only for development with synthetic credentials on a trusted network. */
  allowInsecureHttp?: boolean;
  timeoutMs?: number;
  /** Total multipart POST budget, defaulting to timeoutMs. */
  uploadTimeoutMs?: number;
  maxRetries?: number;
  fetch?: typeof fetch;
}

export interface CallOptions {
  signal?: AbortSignal;
}

export interface RequestOptions extends CallOptions {
  deadlineAt?: number;
  deadline?: AbortSignal;
}

export interface PollWaitOptions extends CallOptions {
  /** Total budget for the wait, including reads and sleeps. Default 30 000 ms. */
  deadlineMs?: number;
  /** First polling interval, growing by 1.4x up to 2 s. Default 150 ms. */
  pollMs?: number;
}

export interface CompletionOptions<Result = Submission> {
  /** Called once with the operation's completed result. A rejection propagates unchanged. */
  onComplete?: (result: Result) => void | Promise<void>;
}
export interface WaitOptions extends PollWaitOptions, CompletionOptions {}

/** Only the waiter can supply a monotonic deadline, even for JavaScript callers. */
export function directRequest({ signal }: CallOptions): RequestOptions {
  return signal === undefined ? {} : { signal };
}

export function checkCompletionHandler(handler: unknown) {
  if (handler != null && typeof handler !== "function")
    throw new TypeError("Expected onComplete to be a function");
}

export const MAX_TIMER_MS = 2147483647;

export async function sleep(ms: number, signal?: AbortSignal) {
  await new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}
