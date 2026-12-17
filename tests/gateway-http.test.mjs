// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { Readable } from "node:stream";
import { inspect } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import {
  AmbiguousSubmissionError,
  GatewayError,
  HttpStatusError,
  PolicyReportPendingError,
  PollTimeoutError,
  ProtocolError,
  RequestTimeoutError,
  ScintxClient,
  TransportError,
  UnsupportedStateError,
  parseSubmission,
} from "@eclipse-scintx/sdk";
import {
  fixture,
  behavior,
  behaviorClient,
  requestBudgetClient,
} from "./client-test-support.mjs";

const probe = { status: "ok", instanceId: "gateway", version: "1" };

test("shared behavior: bearer-transport", async () => {
  const token = "synthetic-credential";
  for (const baseUrl of [
    "http://gateway.example",
    "http://127.0.0.1",
    "http://localhost",
  ]) {
    assert.throws(() => new ScintxClient({ baseUrl, token }), /HTTPS/);
    assert.throws(
      () => new ScintxClient({ baseUrl, token, allowInsecureHttp: "false" }),
      /HTTPS/,
    );
    const client = new ScintxClient({
      baseUrl,
      token,
      allowInsecureHttp: true,
      fetch: async (_url, init) => {
        assert.equal(init.headers.Authorization, "Bearer " + token);
        assert.equal(init.redirect, "manual");
        return Response.json(probe);
      },
    });
    assert.deepEqual(await client.health(), probe);
  }
});

test("shared behavior: empty-url-delimiters", () => {
  for (const suffix of ["?", "#", "?#"]) {
    const baseUrl = "https://gateway.example/prefix" + suffix;
    assert.throws(() => new ScintxClient({ baseUrl }), TypeError);
  }
});

function checkSubmissionFields(snapshot) {
  const receipt = fixture(behavior["polling-resume"].receipt);
  for (const status of ["accepted", "running"]) {
    for (const field of [
      "reason",
      "completedAt",
      "providerSummary",
      "evidenceStatus",
      "policyVerdict",
      "aggregateReport",
      "policyReport",
      "error",
    ]) {
      const value = field === "error" ? "unexpected" : snapshot[field];
      assert.notEqual(value, undefined);
      assert.throws(
        () => parseSubmission({ ...receipt, status, [field]: value }),
        ProtocolError,
      );
    }
  }
  for (const key of ["attempts", "interruptions"]) {
    for (const count of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1])
      assert.throws(() => parseSubmission({ ...receipt, [key]: count }), ProtocolError);
    for (const count of [0, 1, Number.MAX_SAFE_INTEGER])
      assert.equal(parseSubmission({ ...receipt, [key]: count })[key], count);
  }
  for (const key of ["selected", "completed", "partial", "undetermined", "errored"]) {
    const providerSummary = { ...snapshot.providerSummary, [key]: -1 };
    assert.throws(
      () => parseSubmission({ ...snapshot, providerSummary }),
      ProtocolError,
    );
  }
  const digest = { algorithm: "sha256", value: "0".repeat(64) };
  for (const artifact of [
    {},
    { purl: "invalid" },
    { purl: "pkg:npm/x", digest },
    { submittedPurl: "pkg:npm/x", digest },
    { digest: { ...digest, value: "a" } },
    { contentMeta: { sha256: digest.value, sizeBytes: 0 } },
    { contentMeta: { sha256: "bad", sizeBytes: 1 } },
  ])
    assert.throws(() => parseSubmission({ ...receipt, artifact }), ProtocolError);
  for (const artifact of [
    { purl: "pkg:npm/x", submittedPurl: "pkg:NPM/x" },
    { digest },
    { contentMeta: { sha256: digest.value, sizeBytes: 1 } },
  ])
    assert.deepEqual(parseSubmission({ ...receipt, artifact }).artifact, artifact);
}

test("shared behavior: malformed-response", async () => {
  const body = JSON.stringify({ ...probe, extra: "value" });
  for (const payload of [
    "[]",
    ...["NaN", "Infinity", "-Infinity", "1e999"].map((token) =>
      body.replace('"value"', token),
    ),
    Buffer.from(body, "utf16le"),
    Buffer.from(body.replace("value", "ÿ"), "latin1"),
  ]) {
    const invalid = behaviorClient(() => new Response(payload));
    await assert.rejects(invalid.client.health(), ProtocolError);
    await assert.rejects(invalid.client.ready(), ProtocolError);
    assert.deepEqual(invalid.calls, ["GET /healthz", "GET /readyz"]);
  }
  const snapshot = fixture(behavior.terminal);
  checkSubmissionFields(snapshot);
  for (const field of ["id", "status"]) {
    assert.throws(() => parseSubmission({ ...snapshot, [field]: " " }), ProtocolError);
  }
  for (const field of ["acceptedAt", "completedAt"]) {
    for (const invalid of [
      "bad-time",
      "2026-01-01T00:00:00",
      "2026-02-30T00:00:00Z",
      "2026-01-01T12:00Z",
      "2026-01-01T00:00:00+18:01",
      "2026-01-01T00:00:00.1234567890Z",
      "0000-01-01T00:00:00Z",
    ]) {
      assert.throws(
        () => parseSubmission({ ...snapshot, [field]: invalid }),
        ProtocolError,
      );
    }
    for (const valid of [
      "2026-01-01T00:00:00.123456789+00:00",
      "2026-01-01t00:00:00z",
      "2026-01-01T00:00:00-18:00",
    ]) {
      assert.equal(parseSubmission({ ...snapshot, [field]: valid })[field], valid);
    }
  }
});

test("shared behavior: probe-results-preserve-extensions", async () => {
  const response = { ...probe, extra: { revision: "next" } };
  const { client, calls } = behaviorClient(() => Response.json(response));
  assert.deepEqual(await client.health(), response);
  assert.deepEqual(await client.ready(), response);
  assert.deepEqual(calls, ["GET /healthz", "GET /readyz"]);
  for (const op of ["health", "ready"]) {
    const fields =
      op === "health" ? ["status", "instanceId", "version"] : ["status", "instanceId"];
    const required = Object.fromEntries(fields.map((key) => [key, probe[key]]));
    const valid = behaviorClient(() => Response.json(required));
    assert.deepEqual(await valid.client[op](), required);
    for (const key of fields) {
      for (const value of [undefined, null, 42]) {
        const invalid = behaviorClient(() =>
          Response.json({ ...required, [key]: value }),
        );
        await assert.rejects(invalid.client[op](), ProtocolError);
      }
    }
  }
});

test("shared behavior: problem-title-fallback", async () => {
  for (const body of [
    "{}",
    '{"title":null}',
    '{"title":422}',
    "busy",
    "",
    "x".repeat(8191),
    "x".repeat(8192),
    "x".repeat(8193),
    new Uint8Array([255]),
  ]) {
    const { client, calls, id } = behaviorClient(
      () => new Response(body, { status: 422 }),
    );
    const problem = { title: "http_error", status: 422 };
    if (typeof body === "string" && body && Buffer.byteLength(body) <= 8192)
      problem.detail = body;
    for (const method of ["POST", "GET"]) {
      const request =
        method === "POST"
          ? client.submissions.create(behavior.artifact)
          : client.submissions.get(id).fetch();
      await assert.rejects(request, (error) => {
        assert.ok(error instanceof HttpStatusError);
        assert.equal(error.status, 422);
        assert.equal(error.method, method);
        assert.equal(error.submissionId, method === "GET" ? id : undefined);
        assert.deepEqual(error.problem, problem);
        return true;
      });
    }
    assert.deepEqual(calls, ["POST /v1/submissions", "GET /v1/submissions/" + id]);
  }
});

test("shared behavior: request-budget", async (t) => {
  const accepted = fixture(behavior["polling-resume"].receipt);
  const baseUrl = "https://gateway.example";
  const upload = { content: new Uint8Array([1]) };
  const client = requestBudgetClient();
  assert.equal((await client.submissions.create(upload)).id, accepted.id);
  const defaultBudget = new ScintxClient({
    baseUrl,
    timeoutMs: 50,
    fetch: async (_url, init) => {
      await sleep(1000, undefined, { signal: init.signal });
      return Response.json(accepted, { status: 202 });
    },
  });
  await assert.rejects(
    defaultBudget.submissions.create(upload),
    (error) =>
      error instanceof AmbiguousSubmissionError &&
      error.cause instanceof RequestTimeoutError,
  );
  await assert.rejects(
    client.submissions.get(accepted.id).fetch(),
    RequestTimeoutError,
  );
  for (const invalid of [0, -1, NaN, Infinity, 2147483648]) {
    assert.throws(
      () => new ScintxClient({ baseUrl, uploadTimeoutMs: invalid }),
      TypeError,
    );
  }

  // Advance time during synchronous validation, after the GET body was decoded.
  let now = 0;
  let elapsed = 0;
  t.mock.method(globalThis.performance, "now", () => now);
  const iso = Date.prototype.toISOString;
  t.mock.method(Date.prototype, "toISOString", function () {
    now = elapsed;
    return iso.call(this);
  });
  const terminal = fixture(behavior.terminal);
  const read = new ScintxClient({
    baseUrl,
    timeoutMs: 100,
    fetch: async () => Response.json(terminal),
  }).submissions.get(terminal.id);
  elapsed = 99;
  assert.deepEqual(await read.fetch(), terminal);
  now = 0;
  elapsed = 100;
  await assert.rejects(read.fetch({ onComplete: assert.fail }), RequestTimeoutError);
});

test("shared behavior: request-metadata", async () => {
  const { version } = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  assert.throws(
    () => new ScintxClient({ baseUrl: "https://gateway.example", token: "" }),
    TypeError,
  );
  const future = new Date(Date.now() + 60000).toUTCString();
  const past = "Tue, 15 Dec 1998 15:00:00 GMT";
  const hints = [
    "2",
    "000002",
    "999999",
    "1000000",
    "-2",
    "2.5",
    "²",
    "bad",
    future,
    past,
    "15 Dec 1998 15:00:00 GMT",
    "Tue, 15 Dec 1998 15:00:00 +0000",
    "Mon, 15 Dec 1998 15:00:00 GMT",
    "Tue, 1 Dec 1998 15:00:00 GMT",
    "Tue, 31 Feb 1998 15:00:00 GMT",
  ];
  let index = 0;
  const { client, id } = behaviorClient(async (_terminal, init) => {
    assert.equal(init.headers["User-Agent"], "scintx-typescript/" + version);
    assert.equal(init.headers.Accept, "application/json");
    if (init.method === "POST") {
      const body = await new Response(init.body, { headers: init.headers }).text();
      assert.ok(body.includes('filename="a%22b.bin"'));
      return Response.json(fixture(behavior["polling-resume"].receipt), {
        status: 202,
      });
    }
    return Response.json(
      {},
      { status: 409, headers: { "Retry-After": hints[index++] } },
    );
  });
  for (const content of [new Uint8Array([1]), Readable.from([Buffer.from([1])])])
    await client.submissions.create({ content, filename: 'a"b.bin' });
  for (const hint of hints) {
    await assert.rejects(client.submissions.get(id).fetchPolicyReport(), (error) => {
      assert.ok(error instanceof PolicyReportPendingError);
      if (hint === future)
        assert.ok(error.retryAfterMs > 50000 && error.retryAfterMs <= 60000);
      else if (hint === past) assert.equal(error.retryAfterMs, 0);
      else if (hint === "999999") assert.equal(error.retryAfterMs, 999999000);
      else
        assert.equal(error.retryAfterMs, ["2", "000002"].includes(hint) ? 2000 : 1000);
      return true;
    });
  }
});

test("shared behavior: response-limits", async () => {
  let cancelled = 0;
  function oversized(status) {
    let chunks = 0;
    const bytes = new Uint8Array(64 * 1024).fill(32);
    const body = new ReadableStream(
      {
        pull(controller) {
          // Even valid JSON with excessive whitespace exceeds the wire budget.
          if (chunks++ < 257) controller.enqueue(bytes);
          else {
            controller.enqueue(new TextEncoder().encode('{"status":"ok"}'));
            controller.close();
          }
        },
        cancel() {
          cancelled++;
        },
      },
      { highWaterMark: 0 },
    );
    return new Response(body, { status });
  }
  const { client, id } = behaviorClient(() => responses.shift());
  const responses = [
    oversized(200),
    oversized(202),
    oversized(400),
    new Response("unavailable", { status: 404 }),
    Response.json(fixture(behavior.terminal)),
  ];
  await assert.rejects(
    client.health(),
    (error) => error instanceof ProtocolError && error.message.includes("16 MiB"),
  );
  await assert.rejects(
    client.submissions.create(behavior.artifact),
    (error) =>
      error instanceof AmbiguousSubmissionError && error.cause instanceof ProtocolError,
  );
  await assert.rejects(client.health(), (error) => {
    assert.ok(error instanceof HttpStatusError);
    assert.deepEqual(error.problem, { title: "http_error", status: 400 });
    return true;
  });
  assert.equal(cancelled, 3);
  await assert.rejects(
    client.ready(),
    (error) => error.problem.title === "http_error" && error.problem.status === 404,
  );
  const snapshot = await client.submissions.get(id).fetch();
  assert.equal(snapshot.reason, "all_providers_completed");
  assert.equal(snapshot.policy.id, "baseline-security");
  assert.equal(snapshot.providerSummary.completed, 2);
  assert.equal(snapshot.policyVerdict, "satisfied");
  assert.equal(snapshot.evidenceStatus, "complete");

  const limit = 16 * 1024 * 1024;
  const json = JSON.stringify(snapshot);
  for (const size of [limit - 1, limit, limit + 1]) {
    responses.push(new Response(json + " ".repeat(size - Buffer.byteLength(json))));
    const read = client.submissions.get(id).fetch();
    if (size > limit) await assert.rejects(read, ProtocolError);
    else assert.deepEqual(await read, snapshot);
  }
});

test("shared behavior: retry-contract", async (t) => {
  const baseUrl = "https://gateway.example";
  assert.doesNotThrow(() => new ScintxClient({ baseUrl, maxRetries: 5 }));
  const timeout = t.mock.method(AbortSignal, "timeout");
  const sleepTimer = t.mock.method(globalThis, "setTimeout");
  const busy = t.mock.fn(async () => new Response(null, { status: 503 }));
  await assert.rejects(new ScintxClient({ baseUrl, fetch: busy }).health(), {
    status: 503,
  });
  assert.equal(busy.mock.callCount(), 3);
  assert.deepEqual(
    timeout.mock.calls.map((call) => call.arguments[0]),
    [10000],
  );
  assert.deepEqual(
    sleepTimer.mock.calls.map((call) => call.arguments[1]),
    [100, 200],
  );
  t.mock.restoreAll();
  let attempts = 0;
  const lost = new ScintxClient({
    baseUrl,
    timeoutMs: 50,
    maxRetries: 2,
    fetch: async () => {
      attempts++;
      throw new Error("connection lost");
    },
  });
  await assert.rejects(lost.health(), TransportError);
  assert.equal(attempts, 1);
  const calls = [];
  const accepted = fixture(behavior["polling-resume"].receipt);
  const retry = (hint = "0") =>
    new Response(null, { status: 503, headers: { "Retry-After": hint } });
  const redirect = (status) =>
    new Response(null, { status, headers: { Location: "https://other.example" } });
  const responses = [retry(), retry("1000000"), Response.json(accepted), retry()];
  const redirects = [302, 307];
  for (const status of redirects) responses.push(redirect(status), redirect(status));
  const client = new ScintxClient({
    baseUrl,
    maxRetries: 2,
    fetch: async (url, init) => {
      const response = responses.shift();
      calls.push([init.method, response.status]);
      assert.equal(new URL(url).origin, baseUrl);
      assert.equal(init.redirect, "manual");
      return response;
    },
  });
  const handle = client.submissions.get(accepted.id);
  assert.deepEqual(await handle.fetch(), accepted);
  await assert.rejects(client.submissions.create(behavior.artifact), {
    method: "POST",
    status: 503,
  });
  for (const status of redirects) {
    await assert.rejects(handle.fetch(), { method: "GET", status });
    await assert.rejects(client.submissions.create(behavior.artifact), {
      method: "POST",
      status,
    });
  }
  assert.deepEqual(calls, [
    ["GET", 503],
    ["GET", 503],
    ["GET", 200],
    ["POST", 503],
    ["GET", 302],
    ["POST", 302],
    ["GET", 307],
    ["POST", 307],
  ]);
  assert.equal(responses.length, 0);
  for (const config of [
    { baseUrl: "ftp://example.org" },
    { baseUrl: "https://user@example.org" },
    { baseUrl: baseUrl + "?q=1" },
    { baseUrl: baseUrl + "#frag" },
    { timeoutMs: 0 },
    { maxRetries: -1 },
    { maxRetries: 6 },
    { maxRetries: 1.5 },
  ])
    assert.throws(() => new ScintxClient({ baseUrl, ...config }), TypeError);
});

test("shared behavior: create-dispatch-outcomes", async (t) => {
  for (const [codes, expected, syscall] of [
    [["ENOTFOUND"], TransportError],
    [["EAI_AGAIN"], TransportError],
    [["DEPTH_ZERO_SELF_SIGNED_CERT"], TransportError],
    [["ERR_TLS_CERT_ALTNAME_INVALID"], TransportError],
    [["ENOTFOUND", "ECONNREFUSED"], TransportError],
    [["UND_ERR_CONNECT_TIMEOUT"], RequestTimeoutError],
    [["ETIMEDOUT"], RequestTimeoutError, "connect"],
    [["ETIMEDOUT"], AmbiguousSubmissionError],
    [["ETIMEDOUT"], AmbiguousSubmissionError, "read"],
    [["ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR"], AmbiguousSubmissionError],
    [["ECONNRESET"], AmbiguousSubmissionError],
    [["ECONNREFUSED", "ECONNRESET"], AmbiguousSubmissionError],
  ]) {
    const attempts = codes.map((code) => Object.assign(new Error(), { code, syscall }));
    const failure = new TypeError("fetch failed", {
      cause: attempts.length === 1 ? attempts[0] : new AggregateError(attempts),
    });
    const { client, calls } = behaviorClient(() => {
      throw failure;
    });
    await assert.rejects(client.submissions.create(behavior.artifact), (error) => {
      assert.ok(error instanceof expected, codes.join(", "));
      assert.equal(error.cause, failure);
      return true;
    });
    assert.deepEqual(calls, ["POST /v1/submissions"]);
  }

  let now = 0;
  t.mock.method(globalThis.performance, "now", () => now);
  const { client, calls } = behaviorClient(assert.fail);
  const artifact = {
    get purl() {
      now = 10000;
      return behavior.artifact.purl;
    },
  };
  await assert.rejects(client.submissions.create(artifact), RequestTimeoutError);
  const upload = {
    get content() {
      now = 20000;
      return new Uint8Array([1]);
    },
  };
  await assert.rejects(client.submissions.create(upload), RequestTimeoutError);
  assert.deepEqual(calls, []);
});

test("shared behavior: validated-receipt", async () => {
  const receipt = fixture(behavior["polling-resume"].receipt);
  const bytes = new TextEncoder().encode(JSON.stringify(receipt));
  for (const complete of [true, false]) {
    const controller = new AbortController();
    const { client, calls } = behaviorClient(() => {
      const body = new ReadableStream({
        start(stream) {
          stream.enqueue(bytes.slice(0, -1));
        },
        pull(stream) {
          if (complete) {
            stream.enqueue(bytes.slice(-1));
            stream.close();
          }
          controller.abort();
          if (!complete) stream.error(controller.signal.reason);
        },
      });
      return new Response(body, { status: 202 });
    });
    const created = client.submissions.create(behavior.artifact, {
      signal: controller.signal,
    });
    if (complete) {
      const handle = await created;
      assert.equal(handle.id, receipt.id);
      assert.deepEqual(handle.acceptedSnapshot, receipt);
    } else {
      await assert.rejects(created, (error) => {
        assert.ok(error instanceof AmbiguousSubmissionError);
        assert.equal(error.cause, controller.signal.reason);
        return true;
      });
    }
    assert.equal(controller.signal.aborted, true);
    assert.deepEqual(calls, ["POST /v1/submissions"]);
  }
});

test("shared behavior: gateway-catch-scope", async () => {
  const { client, calls, id } = behaviorClient(
    () => new Response(null, { status: 404 }),
  );
  const handle = client.submissions.get(id);
  for (const error of [
    new HttpStatusError(404, {}, "GET", "/probe", null),
    new TransportError(),
    new ProtocolError(),
    new AmbiguousSubmissionError(),
    new UnsupportedStateError({ id, status: "unknown" }),
    new PollTimeoutError(id),
    new PolicyReportPendingError(id, 1000),
  ]) {
    assert.ok(error instanceof GatewayError, error.name);
    assert.ok(error instanceof Error);
  }
  await assert.rejects(handle.fetch(), (error) => {
    assert.ok(error instanceof GatewayError);
    assert.ok(error instanceof HttpStatusError);
    assert.equal(error.status, 404);
    assert.equal(error.submissionId, id);
    return true;
  });
  assert.equal(new RequestTimeoutError() instanceof GatewayError, false);
  assert.equal(new TypeError() instanceof GatewayError, false);
  for (const reason of [Object.freeze(new TransportError("stop")), "stop"]) {
    const options = { signal: AbortSignal.abort(reason) };
    for (const request of [
      () => client.health(options),
      () => client.ready(options),
      () => client.submissions.create(behavior.artifact, options),
      () => handle.fetch(options),
      () => handle.fetchAggregateReport(options),
      () => handle.fetchPolicyReport(options),
    ]) {
      await assert.rejects(request(), (error) => {
        assert.equal(error.name, "AbortError");
        assert.equal(error.cause, reason);
        assert.equal(error instanceof GatewayError, false);
        return true;
      });
    }
  }
  assert.deepEqual(calls, ["GET /v1/submissions/" + id]);
});

test("a caller abort reason cannot impersonate an HTTP rejection after dispatch", async () => {
  const controller = new AbortController();
  const reason = new HttpStatusError(422, {}, "POST", "/other", null);
  const { client, calls } = behaviorClient((_terminal, init) => {
    controller.abort(reason);
    init.signal.throwIfAborted();
  });
  await assert.rejects(
    client.submissions.create(behavior.artifact, { signal: controller.signal }),
    (error) => {
      assert.ok(error instanceof AmbiguousSubmissionError);
      assert.equal(error.cause, reason);
      return true;
    },
  );
  assert.deepEqual(calls, ["POST /v1/submissions"]);
});

test("direct requests never read an internal workflow clock from caller options", async () => {
  const { client, id, calls } = behaviorClient(
    () => new Response(null, { status: 422 }),
  );
  const handle = client.submissions.get(id);
  const options = { deadlineAt: 0 };
  for (const request of [
    () => client.health(options),
    () => client.ready(options),
    () => client.submissions.create(behavior.artifact, options),
    () => handle.fetch(options),
    () => handle.fetchAggregateReport(options),
    () => handle.fetchPolicyReport(options),
  ]) {
    await assert.rejects(request(), HttpStatusError);
  }
  assert.equal(calls.length, 6);
});

test("client errors have stable diagnostic names", () => {
  for (const [error, name] of [
    [new GatewayError(), "GatewayError"],
    [new HttpStatusError(404, {}, "GET", "/probe", null), "HttpStatusError"],
    [new TransportError(), "TransportError"],
    [new ProtocolError(), "ProtocolError"],
    [new RequestTimeoutError(), "RequestTimeoutError"],
    [new AmbiguousSubmissionError(), "AmbiguousSubmissionError"],
    [new PolicyReportPendingError("saved", 1000), "PolicyReportPendingError"],
  ]) {
    assert.equal(error.name, name);
    assert.equal(error instanceof Error, true);
  }
});

test("client and handles keep credentials out of JSON and diagnostic output", async () => {
  const token = "synthetic-credential";
  const client = new ScintxClient({
    baseUrl: "https://gateway.example",
    token,
    fetch: async (_url, init) => {
      assert.equal(init.headers.Authorization, "Bearer " + token);
      return Response.json(fixture(behavior["polling-resume"].receipt), {
        status: 202,
      });
    },
  });
  const handle = await client.submissions.create(behavior.artifact);
  for (const value of [client, handle, client.submissions.get(handle.id)]) {
    assert.equal(JSON.stringify(value).includes(token), false);
    assert.equal(
      inspect(value, { depth: null, showHidden: true }).includes(token),
      false,
    );
  }
});

test("M2 read honors retry budget, plain errors, exact status, and preserved response fields", async () => {
  const row = fixture(behavior.terminal);
  const responses = [
    new Response("", { status: 429, headers: { "Retry-After": "0" } }),
    Response.json({ ...row, extra: "extra" }),
    new Response("busy", { status: 503, headers: { "Retry-After": "120" } }),
    Response.json(row, { status: 201 }),
    Response.json({ ...row, schemaVersion: "2" }),
    new Response("no such job", { status: 404 }),
    new Response("", { status: 307, headers: { Location: "http://other" } }),
  ];
  const handle = new ScintxClient({
    baseUrl: "http://gateway",
    fetch: async () => responses.shift(),
  }).submissions.get(row.id);
  assert.equal((await handle.fetch()).extra, "extra");
  await assert.rejects(
    handle.fetch(),
    (e) => e.status === 503 && e.retryAfter === "120" && e.problem.detail === "busy",
  );
  await assert.rejects(handle.fetch(), ProtocolError);
  await assert.rejects(handle.fetch(), ProtocolError);
  await assert.rejects(
    handle.fetch(),
    (e) => e.status === 404 && e.problem.detail === "no such job",
  );
  await assert.rejects(handle.fetch(), (e) => e.status === 307);
  assert.equal(responses.length, 0);
});
