// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AmbiguousSubmissionError,
  ProtocolError,
  ScintxClient,
  HttpStatusError,
  TransportError,
  artifacts,
  hasSubmission,
  parseAggregateReport,
  parsePolicyReport,
  parseSubmission,
} from "@eclipse-scintx/sdk";
import {
  fixture,
  behavior,
  behaviorClient,
  unusableReceipts,
} from "./client-test-support.mjs";

test("shared behavior: receipt-id-format", async () => {
  const receipt = fixture(behavior["polling-resume"].receipt);
  for (const id of [
    "submission-1",
    "submission-" + "A".repeat(32),
    "submission-" + "a".repeat(33),
    receipt.id + "\n",
    "legacy/id",
  ]) {
    const { client, calls } = behaviorClient(() =>
      Response.json({ ...receipt, id }, { status: 202 }),
    );
    await assert.rejects(
      client.submissions.create(behavior.artifact),
      (error) =>
        error instanceof AmbiguousSubmissionError &&
        error.cause instanceof ProtocolError,
    );
    assert.deepEqual(calls, ["POST /v1/submissions"]);
  }
  const { client, calls } = behaviorClient(() =>
    Response.json({ ...receipt, id: "legacy/id" }),
  );
  assert.equal((await client.submissions.get("legacy/id").fetch()).id, "legacy/id");
  assert.deepEqual(calls, ["GET /v1/submissions/legacy%2Fid"]);
});

test("shared behavior: submission-location-conflict", async () => {
  const scenario = behavior["submission-location-conflict"];
  const receipt = fixture(behavior["polling-resume"].receipt);
  const path = "/v1/submissions/" + receipt.id;
  assert.notEqual(scenario.location, path);
  for (const location of [
    scenario.location,
    "https://other.example" + scenario.location,
    "/proxy" + path,
    "malformed value",
    null,
  ]) {
    const { client, calls } = behaviorClient((terminal, init) =>
      init.method === "POST"
        ? Response.json(receipt, {
            status: 202,
            headers: location === null ? {} : { Location: location },
          })
        : Response.json(terminal),
    );
    const handle = await client.submissions.create(behavior.artifact);
    assert.equal(handle.id, receipt.id);
    assert.deepEqual(handle.acceptedSnapshot, receipt);
    assert.equal(client.submissions.get(handle.id).acceptedSnapshot, undefined);
    assert.equal("snapshot" in handle, false);
    assert.equal(handle.location, location);
    assert.equal((await handle.fetch()).id, receipt.id);
    assert.deepEqual(calls, ["POST /v1/submissions", "GET " + path]);
  }
});

test("shared behavior: submission-outcomes", async () => {
  for (const status of [422, 500, 502, 504]) {
    const problem = { title: status === 500 ? "storage_error" : "failure" };
    const { client, calls } = behaviorClient(() => Response.json(problem, { status }));
    await assert.rejects(client.submissions.create(behavior.artifact), (error) => {
      const ambiguous = status !== 422;
      assert.equal(error instanceof AmbiguousSubmissionError, ambiguous);
      const http = ambiguous ? error.cause : error;
      assert.ok(http instanceof HttpStatusError);
      assert.equal(http.status, status);
      assert.deepEqual(http.problem, problem);
      return true;
    });
    assert.deepEqual(calls, ["POST /v1/submissions"]);
  }
  for (const code of ["ECONNREFUSED", "ECONNRESET", "interrupted"]) {
    const controller = new AbortController();
    const failure = new TypeError("fetch failed", {
      cause: Object.assign(new Error(), { code }),
    });
    const { client, calls } = behaviorClient(() => {
      if (code === "interrupted") controller.abort(failure);
      throw failure;
    });
    await assert.rejects(
      client.submissions.create(behavior.artifact, { signal: controller.signal }),
      (error) => {
        assert.ok(
          error instanceof
            (code === "ECONNREFUSED" ? TransportError : AmbiguousSubmissionError),
        );
        assert.equal(error.cause, failure);
        return true;
      },
    );
    assert.deepEqual(calls, ["POST /v1/submissions"]);
  }
});

test("shared behavior: submission-uncertain-server-error", async () => {
  for (const body of [
    "",
    "<html>internal error</html>",
    JSON.stringify({ title: "internal_error" }),
    JSON.stringify({ title: "storage_error", detail: "x".repeat(8192) }),
  ]) {
    const { client, calls } = behaviorClient(() => new Response(body, { status: 500 }));
    await assert.rejects(client.submissions.create(behavior.artifact), (error) => {
      assert.ok(error instanceof AmbiguousSubmissionError);
      assert.ok(error.cause instanceof HttpStatusError);
      assert.equal(error.cause.status, 500);
      assert.equal(hasSubmission(error), false);
      return true;
    });
    assert.deepEqual(calls, ["POST /v1/submissions"]);
  }
});

test("shared behavior: submission-unusable-receipt", async () => {
  for (const [status, body, header] of unusableReceipts()) {
    const { client, calls } = behaviorClient(
      () => new Response(body, { status, headers: { Location: header } }),
    );
    await assert.rejects(client.submissions.create(behavior.artifact), (error) => {
      assert.ok(error instanceof AmbiguousSubmissionError);
      assert.ok(error.cause instanceof ProtocolError);
      assert.equal(hasSubmission(error), false);
      assert.equal("submissionId" in error, false);
      assert.equal("receiptId" in error, false);
      return true;
    });
    assert.deepEqual(calls, ["POST /v1/submissions"]);
  }
});

test("shared behavior: terminal-contract", async () => {
  const completed = fixture(behavior.terminal);
  const partial = fixture("cases/50-oss-401-partial.terminal.json");
  const failed = fixture("cases/63-both-500-failed.terminal.json");
  for (const snapshot of [completed, partial, failed]) {
    for (const key of ["completedAt", "reason"]) {
      const invalid = { ...snapshot };
      delete invalid[key];
      assert.throws(() => parseSubmission(invalid), ProtocolError);
    }
    assert.equal(
      parseSubmission({ ...snapshot, reason: "new_reason" }).reason,
      "new_reason",
    );
  }
  const missingError = { ...failed };
  delete missingError.error;
  for (const bad of [
    missingError,
    { ...failed, error: " " },
    { ...failed, reason: completed.reason },
    { ...partial, reason: completed.reason },
    { ...completed, reason: " " },
    { ...completed, reason: failed.reason },
    { ...completed, error: "unexpected" },
    { ...partial, error: "unexpected" },
  ]) {
    const { client } = behaviorClient(() => Response.json(bad));
    let notified = false;
    await assert.rejects(
      client.submissions.get(bad.id).fetch({
        onComplete() {
          notified = true;
        },
      }),
      ProtocolError,
    );
    assert.equal(notified, false);
  }
  const noProviderId = fixture(behavior.terminal);
  delete noProviderId.reports[0].id;
  assert.throws(() => parseSubmission(noProviderId), ProtocolError);
  noProviderId.reports[0].id = "";
  assert.throws(() => parseSubmission(noProviderId), ProtocolError);
  for (const field of ["id", "title", "providerRunId"]) {
    const data = fixture("cases/01-readme-lodash.terminal.json");
    const provider = data.reports.find((r) => r.provider === "osv");
    const finding = provider.capabilities.threats.checks.malware.findings[0];
    if (field === "providerRunId") provider.providerRunId = "";
    else finding[field] = "";
    assert.throws(() => parseSubmission(data), ProtocolError);
  }
  const report = partial.reports.find((r) => r.provider === "ossindex");
  report.capabilities.vulnerabilities.checks["known-vulnerabilities"].error.message =
    "";
  assert.throws(() => parseSubmission(partial), ProtocolError);
  const aggregate = completed.aggregateReport;
  aggregate.providerReports[0].providerRunId = "";
  assert.throws(() => parseSubmission(completed), ProtocolError);
  const { client } = behaviorClient(() => Response.json(aggregate));
  await assert.rejects(
    client.submissions.get(completed.id).fetchAggregateReport(),
    ProtocolError,
  );
});

test("shared behavior: parser-ownership", () => {
  const terminal = fixture(behavior.terminal);
  for (const [document, parse] of [
    [terminal, parseSubmission],
    [terminal.aggregateReport, parseAggregateReport],
    [terminal.policyReport, parsePolicyReport],
  ]) {
    const input = { ...document, future: [{ nested: ["original"] }] };
    const expected = globalThis.structuredClone(input);
    const parsed = parse(input, terminal.id);
    input.artifact.purl = "pkg:npm/changed@1";
    input.future[0].nested.push("caller");
    assert.deepEqual(parsed, expected);
    parsed.artifact.purl = "pkg:npm/edited@1";
    parsed.future[0].nested.push("returned");
    assert.equal(input.artifact.purl, "pkg:npm/changed@1");
    assert.deepEqual(input.future[0].nested, ["original", "caller"]);
  }
});

test("dot segments never become submission paths", async () => {
  for (const id of [".", ".."]) {
    const { client, calls } = behaviorClient(() =>
      Response.json(
        { ...fixture(behavior["polling-resume"].receipt), id },
        { status: 202 },
      ),
    );
    assert.throws(() => client.submissions.get(id), TypeError);
    await assert.rejects(
      client.submissions.create(behavior.artifact),
      (error) => error instanceof AmbiguousSubmissionError && !error.submissionId,
    );
    assert.deepEqual(calls, ["POST /v1/submissions"]);
  }
});

test("M2 rejects mixed inputs before transport and never replays an ambiguous create", async () => {
  let requests = 0;
  const client = new ScintxClient({
    baseUrl: "http://gateway",
    fetch: async () => {
      requests++;
      throw new Error("lost");
    },
  });
  for (const input of [
    {},
    { purl: " " },
    { purl: "x", content: new Uint8Array() },
    { artifact: { purl: "x" } },
    { artifact: behavior.artifact },
    { artifact: { artifact: behavior.artifact } },
    { digest: { algorithm: "sha512", value: "aa" } },
    { digest: { algorithm: ["sha256"], value: "0".repeat(64) } },
    { digest: { algorithm: "sha256", value: "0".repeat(64), extra: "x" } },
    { digest: { algorithm: "sha256" } },
    { digest: null },
    Object.assign(Object.create({ purl: "pkg:npm/example" }), { extra: 1 }),
    { content: new Uint8Array([1]), mediaType: null },
    { content: new Uint8Array([1]), filename: null },
    { purl: "x", policy_ref: "old" },
  ])
    await assert.rejects(client.submissions.create(input), TypeError);
  assert.equal(requests, 0);
  await assert.rejects(
    client.submissions.create(behavior.artifact, {
      idempotencyKey: "old-key",
    }),
    AmbiguousSubmissionError,
  );
  assert.equal(requests, 1);
  const id = fixture(behavior["polling-resume"].receipt).id;
  const broken = new ScintxClient({
    baseUrl: "http://gateway",
    fetch: async () =>
      new Response("bad", {
        status: 202,
        headers: { Location: "/v1/submissions/" + id },
      }),
  });
  await assert.rejects(
    broken.submissions.create(behavior.artifact),
    (err) =>
      err instanceof AmbiguousSubmissionError &&
      err.submissionId === undefined &&
      err.cause instanceof ProtocolError,
  );
});

test("artifacts.fromHex parses bare and prefixed digests like the other SDKs", () => {
  assert.deepEqual(artifacts.fromHex("SHA256:" + "AB".repeat(32)), {
    digest: { algorithm: "sha256", value: "ab".repeat(32) },
  });
  assert.equal(artifacts.fromHex("c".repeat(128)).digest.algorithm, "sha512");
  assert.throws(() => artifacts.fromHex("sha512:" + "a".repeat(64)), TypeError);
  assert.throws(() => artifacts.fromHex("xyz"), TypeError);
});
