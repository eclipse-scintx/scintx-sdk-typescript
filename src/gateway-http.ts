// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import { createRequire } from "node:module";
import { encodeArtifact, type ArtifactInput } from "./artifact.js";
import * as constants from "./constants.js";
import {
  abortError,
  AmbiguousSubmissionError,
  ProtocolError,
  RequestTimeoutError,
  HttpStatusError,
  TransportError,
} from "./errors.js";
import { GatewayApi } from "./generated-operations.js";
import { responseJson, retryAfterDelay, type Operation } from "./gateway-json.js";
import { MAX_TIMER_MS, sleep, type Config, type RequestOptions } from "./options.js";

const manifest: { version: string } = createRequire(import.meta.url)("../package.json");
export const VERSION = manifest.version;

const receiptId = new RegExp(
  "^submission-[0-9a-f]{" + constants.SUBMISSION_ID_HEX_LENGTH + "}$",
);

function gatewayUrl(config: Config) {
  const url = new URL(config.baseUrl);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    config.baseUrl.includes("?") ||
    config.baseUrl.includes("#")
  )
    throw new TypeError(
      "Expected an HTTP(S) gateway URL without credentials, query or fragment",
    );
  return url;
}

function requestHeaders(config: Config, url: URL) {
  const headers: Record<string, string> = {
    Accept: constants.JSON_MEDIA_TYPE,
    "User-Agent": "scintx-typescript/" + VERSION,
  };
  if (config.token !== undefined) {
    if (typeof config.token !== "string" || !/^[\x21-\x7e]+$/.test(config.token))
      throw new TypeError("Invalid bearer token");
    const allowInsecureHttp =
      config.allowInsecureHttp ?? constants.DEFAULT_ALLOW_INSECURE_HTTP;
    if (url.protocol !== "https:" && allowInsecureHttp !== true)
      throw new TypeError(
        "A bearer token requires HTTPS unless allowInsecureHttp is enabled",
      );
    headers.Authorization = "Bearer " + config.token;
  }
  return headers;
}

function rejected(error: unknown, signal?: AbortSignal): error is HttpStatusError {
  // The write may have committed even if a proxy replaced the gateway's error body.
  return (
    error instanceof HttpStatusError &&
    error !== signal?.reason &&
    !constants.AMBIGUOUS_SUBMISSION_STATUSES.includes(error.status)
  );
}

function submissionFailure(
  error: unknown,
  phase: "sending" | "receiving",
  check: () => void,
  signal?: AbortSignal,
  sourceFailure?: (error: unknown) => Error | undefined,
): Error {
  if (phase === "receiving" && rejected(error, signal)) return error;
  if (signal?.aborted) return new AmbiguousSubmissionError(signal.reason);
  if (phase === "sending") {
    const known = sourceFailure?.(error) ?? connectionFailure(error);
    if (known instanceof RequestTimeoutError) check();
    if (known) return known;
  }
  try {
    check();
  } catch (timeout) {
    return new AmbiguousSubmissionError(timeout);
  }
  return new AmbiguousSubmissionError(error);
}

function retryableReadFailure(error: unknown): Error {
  if (error instanceof ProtocolError) throw error;
  if (error instanceof HttpStatusError) {
    if (!constants.RETRYABLE_READ_STATUSES.includes(error.status)) throw error;
    return error;
  }
  return new TransportError("Gateway read failed", { cause: error });
}

function connectionTimeout(attempt: { code: unknown }) {
  return (
    attempt.code === "UND_ERR_CONNECT_TIMEOUT" ||
    (attempt.code === "ETIMEDOUT" &&
      "syscall" in attempt &&
      attempt.syscall === "connect")
  );
}

function connectionAttempt(error: unknown) {
  if (error instanceof Error && error.name !== "AbortError" && "code" in error)
    return error;
}

function connectionFailure(error: unknown) {
  if (error instanceof Error && error.name === "AbortError") return;
  const cause = error instanceof TypeError ? error.cause : error;
  // Node can try several addresses. Every failure must rule out transmission.
  const attempts: unknown[] = cause instanceof AggregateError ? cause.errors : [cause];
  if (!attempts.length) return;
  let timedOut = false;
  for (const item of attempts) {
    const attempt = connectionAttempt(item);
    if (!attempt) return;
    if (connectionTimeout(attempt)) {
      timedOut = true;
      continue;
    }
    // A socket reset, generic TLS error or timeout could also occur after a write.
    if (
      typeof attempt.code !== "string" ||
      ![
        "ECONNREFUSED",
        "ENOTFOUND",
        "EAI_AGAIN",
        "ERR_TLS_CERT_ALTNAME_INVALID",
        "CERT_HAS_EXPIRED",
        "CERT_NOT_YET_VALID",
        "DEPTH_ZERO_SELF_SIGNED_CERT",
        "SELF_SIGNED_CERT_IN_CHAIN",
        "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
        "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      ].includes(attempt.code)
    )
      return;
  }
  return timedOut
    ? new RequestTimeoutError("Gateway connection timed out", { cause: error })
    : new TransportError("Gateway connection failed", { cause: error });
}

/** Connect the generated gateway operations to the SDK's HTTP transport. */
export class GatewayHttp extends GatewayApi {
  constructor(config: Config) {
    super(new HttpTransport(config));
  }
}

export type GatewayTransport = Pick<HttpTransport, "read" | "submit">;

class HttpTransport {
  private readonly base: string;
  private readonly fetch: typeof fetch;
  readonly #headers: Record<string, string>;
  private readonly timeoutMs: number;
  private readonly uploadTimeoutMs: number;
  private readonly maxRetries: number;
  constructor(config: Config) {
    const url = gatewayUrl(config);
    this.base = url.href.replace(/\/+$/, "");
    this.timeoutMs = config.timeoutMs ?? constants.DEFAULT_TIMEOUT_MS;
    this.uploadTimeoutMs = config.uploadTimeoutMs ?? this.timeoutMs;
    this.maxRetries = config.maxRetries ?? constants.DEFAULT_MAX_RETRIES;
    if (
      [this.timeoutMs, this.uploadTimeoutMs].some(
        (ms) => !Number.isFinite(ms) || ms <= 0 || ms > MAX_TIMER_MS,
      ) ||
      !Number.isInteger(this.maxRetries) ||
      this.maxRetries < 0 ||
      this.maxRetries > constants.MAX_RETRIES
    )
      throw new TypeError("Invalid request timeout or read retry limit");
    this.fetch = config.fetch ?? globalThis.fetch;
    this.#headers = requestHeaders(config, url);
  }
  private budget(options: RequestOptions, limit = this.timeoutMs) {
    const requestEnd = performance.now() + limit;
    const deadline = options.deadlineAt ?? Infinity;
    const end = Math.min(requestEnd, deadline);
    // Choose once, even if synchronous work prevents either timer from firing.
    const workflow = deadline <= requestEnd;
    const timer =
      workflow && options.deadline
        ? options.deadline
        : AbortSignal.timeout(Math.ceil(limit));
    const signal = options.signal ? AbortSignal.any([options.signal, timer]) : timer;
    const check = () => {
      if (options.signal?.aborted) throw abortError(options.signal.reason);
      if (!timer.aborted && performance.now() < end) return;
      if (workflow)
        throw (
          timer.reason ??
          new DOMException("Assessment deadline exceeded", "TimeoutError")
        );
      throw new RequestTimeoutError("SCINTX request timed out", {
        cause: timer.reason,
      });
    };
    check();
    return { end, signal, check };
  }
  async submit<T extends { id: string }>(
    operation: Operation<"POST">,
    input: ArtifactInput,
    options: RequestOptions,
    decode: (value: unknown) => T,
  ) {
    const { signal, check } = this.budget(
      options,
      input && Object.hasOwn(input, "content") ? this.uploadTimeoutMs : this.timeoutMs,
    );
    const { body, contentType, closeUpload, sourceFailure } = encodeArtifact(input);
    const headers = {
      ...this.#headers,
      ...(contentType ? { "Content-Type": contentType } : {}),
    };
    let phase: "preparing" | "sending" | "receiving" = "preparing";
    try {
      // Encoding a large upload may have consumed the remaining budget.
      check();
      phase = "sending";
      const response = await this.fetch(this.base + operation.path, {
        method: operation.method,
        headers,
        body,
        signal,
        redirect: "manual",
        ...(closeUpload ? { duplex: "half" } : {}),
      });
      phase = "receiving";
      const snapshot = decode(await responseJson(response, operation));
      // New M2 receipts must be usable by the gateway's status endpoint.
      // A caller resuming an older job may still supply an opaque saved ID.
      if (!receiptId.test(snapshot.id))
        throw new ProtocolError("Invalid submission receipt ID");
      // Once the response is valid, deliver its ID even if cancellation raced
      // the final byte. A waiter checks cancellation with the snapshot in hand.
      return { snapshot, location: response.headers.get("Location") };
    } catch (error) {
      if (phase === "preparing") throw error;
      throw submissionFailure(error, phase, check, options.signal, sourceFailure);
    } finally {
      // An early HTTP response or failed connection can leave the input only partly consumed.
      await closeUpload?.().catch(() => {});
    }
  }
  /** One logical GET with the shared retry budget. Never retries a 4xx other than 429. */
  async read<T>(
    operation: Operation<"GET">,
    options: RequestOptions,
    parse: (value: unknown) => T,
  ): Promise<T> {
    const { end, signal, check } = this.budget(options);
    for (let attempt = 0; ; attempt++) {
      check();
      let failure: Error;
      try {
        const response = await this.fetch(this.base + operation.path, {
          method: operation.method,
          headers: { ...this.#headers },
          signal,
          redirect: "manual",
        });
        const parsed = await responseJson(response, operation);
        check();
        const result = parse(parsed);
        // Model validation can exhaust the budget before a timer can fire.
        check();
        return result;
      } catch (error) {
        check();
        failure = retryableReadFailure(error);
      }
      const delay =
        retryAfterDelay(
          failure instanceof HttpStatusError ? failure.retryAfter : null,
        ) ??
        Math.min(
          constants.MAX_RETRY_DELAY_MS,
          constants.INITIAL_RETRY_DELAY_MS * constants.RETRY_MULTIPLIER ** attempt,
        );
      if (attempt >= this.maxRetries || delay >= end - performance.now()) throw failure;
      try {
        await sleep(delay, signal);
      } catch (error) {
        check();
        throw error;
      }
    }
  }
}
