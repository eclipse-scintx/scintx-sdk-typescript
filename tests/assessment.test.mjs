// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  AmbiguousSubmissionError,
  PollTimeoutError,
  ProtocolError,
  RequestTimeoutError,
  ScintxClient,
  HttpStatusError,
  TransportError,
  hasSubmission,
} from "@eclipse-scintx/sdk";
import {
  fixture,
  behavior,
  behaviorClient,
  replyClient,
  requestBudgetClient,
  unusableReceipts,
} from "./client-test-support.mjs";

test("shared behavior: assessment-policy-conflict", async () => {
  const policy = fixture(behavior.policyReport);
  for (const conflict of [true, false]) {
    const report = Object.fromEntries(Object.entries(policy).reverse());
    if (conflict) report.policyVerdict = "violated";
    const { client, id } = behaviorClient((terminal, init) =>
      init.method === "POST"
        ? Response.json(terminal, { status: 202 })
        : Response.json(report),
    );
    let notified = false;
    const result = client.assessments.evaluate(behavior.artifact, {
      onComplete() {
        notified = true;
      },
    });
    if (conflict) {
      await assert.rejects(
        result,
        (error) =>
          error instanceof ProtocolError &&
          error.submissionId === id &&
          error.submission.policyReport.policyVerdict === "satisfied",
      );
    } else assert.deepEqual((await result).policyReport, policy);
    assert.equal(notified, !conflict);
  }
});

test("shared behavior: assessment-policy-deadline", async () => {
  const scenario = behavior["assessment-policy-deadline"];
  const { client, calls, id } = behaviorClient(async (terminal, init) => {
    if (init.method === "POST") return Response.json(terminal, { status: 202 });
    try {
      await sleep(scenario.policyDelayMs, undefined, { signal: init.signal });
    } catch (error) {
      if (init.signal.aborted) throw init.signal.reason;
      throw error;
    }
    return Response.json(fixture(behavior.policyReport));
  });
  await assert.rejects(
    client.assessments.evaluate(behavior.artifact, {
      deadlineMs: scenario.deadlineMs,
    }),
    (error) =>
      error instanceof PollTimeoutError &&
      hasSubmission(error) &&
      error.submissionId === id,
  );
  assert.deepEqual(calls, [
    "POST /v1/submissions",
    "GET /v1/submissions/" + id + "/policy-report",
  ]);
});

test("policy validation cannot outlast the assessment or a cancellation", async (t) => {
  let now = 0;
  let duringValidation;
  t.mock.method(globalThis.performance, "now", () => now);
  const hasOwn = Object.hasOwn;
  const terminal = fixture(behavior.terminal);
  // Only the final comparison looks this up on the submission. By then the
  // policy read has already passed its own budget check.
  t.mock.method(Object, "hasOwn", (value, key) => {
    if (key === "evidenceStatus" && value.id === terminal.id) duringValidation?.();
    return hasOwn(value, key);
  });
  for (const [timeoutMs, kind] of [
    [2000, "deadline"],
    [1000, "deadline"],
    [2000, "cancel"],
  ]) {
    now = 0;
    const controller = new AbortController();
    const reason = new Error("stop");
    const calls = [];
    const client = new ScintxClient({
      baseUrl: "http://gateway",
      timeoutMs,
      maxRetries: 0,
      fetch: async (url, init) => {
        calls.push(init.method + " " + new URL(url).pathname);
        if (init.method === "POST") return Response.json(terminal, { status: 202 });
        duringValidation = () => {
          if (kind === "cancel") controller.abort(reason);
          else now = 1000;
        };
        return Response.json(fixture(behavior.policyReport));
      },
    });
    await assert.rejects(
      client.assessments.evaluate(behavior.artifact, {
        deadlineMs: 1000,
        signal: controller.signal,
        onComplete: assert.fail,
      }),
      (error) => {
        if (kind === "cancel") {
          assert.equal(error.name, "AbortError");
          assert.equal(error.cause, reason);
        } else assert.ok(error instanceof PollTimeoutError, error);
        assert.equal(error.submissionId, terminal.id);
        assert.deepEqual(error.submission, terminal);
        return true;
      },
    );
    duringValidation = undefined;
    assert.deepEqual(calls, [
      "POST /v1/submissions",
      "GET /v1/submissions/" + terminal.id + "/policy-report",
    ]);
  }
});

test("shared behavior: assessment-policy-failure", async () => {
  const scenario = behavior["assessment-policy-failure"];
  const { client, calls, id } = behaviorClient((terminal, init) =>
    init.method === "POST"
      ? Response.json(terminal, { status: 202 })
      : Response.json({ title: "policy_failed" }, { status: scenario.status }),
  );
  const notified = [];
  await assert.rejects(
    client.assessments.evaluate(behavior.artifact, {
      onComplete: (result) => {
        notified.push(result);
      },
    }),
    (error) => {
      assert.ok(error instanceof HttpStatusError);
      assert.equal(error.status, scenario.status);
      assert.equal(error.submissionId, id);
      assert.deepEqual(error.submission, fixture(behavior.terminal));
      return true;
    },
  );
  assert.deepEqual(calls, [
    "POST /v1/submissions",
    "GET /v1/submissions/" + id + "/policy-report",
  ]);
  assert.equal(notified.length, scenario.callbackCount);
});

test("shared behavior: assessment-receipt-preserved", async () => {
  const accepted = fixture(behavior["polling-resume"].receipt);
  const running = { ...accepted, status: "running" };
  for (const op of ["run", "evaluate"]) {
    for (const kind of ["http", "connection", "malformed", "cancel"]) {
      const controller = new AbortController();
      const cause = new Error("interrupted");
      const { client, calls } = behaviorClient(() => {
        if (calls.length === 1) return Response.json(accepted, { status: 202 });
        if (calls.length === 2) return Response.json(running);
        if (kind === "http") return Response.json({ title: "failed" }, { status: 500 });
        if (kind === "malformed") return new Response("{");
        if (kind === "cancel") controller.abort(cause);
        throw cause;
      });
      let notified = false;
      await assert.rejects(
        client.assessments[op](behavior.artifact, {
          signal: controller.signal,
          pollMs: 1,
          onComplete() {
            notified = true;
          },
        }),
        (error) => {
          assert.equal(hasSubmission(error), true);
          assert.equal(error.submissionId, accepted.id);
          assert.deepEqual(error.submission, running);
          if (kind === "http") {
            assert.ok(error instanceof HttpStatusError);
            assert.equal(error.status, 500);
            assert.equal(error.problem.title, "failed");
          } else if (kind === "malformed") assert.ok(error instanceof ProtocolError);
          else {
            if (kind === "cancel") assert.equal(error.name, "AbortError");
            else assert.ok(error instanceof TransportError);
            assert.equal(error.cause, cause);
          }
          return true;
        },
      );
      const path = "GET /v1/submissions/" + accepted.id;
      assert.deepEqual(calls, ["POST /v1/submissions", path, path]);
      assert.equal(notified, false);
    }
  }
});

test("shared behavior: assessment-summary-conflict", async () => {
  for (const change of [
    { policyVerdict: "violated" },
    { evidenceStatus: "unavailable" },
    { aggregateReportId: "aggregate-other" },
    {},
  ]) {
    const report = { ...fixture(behavior.policyReport), ...change };
    const { client, calls, id } = behaviorClient((terminal, init) => {
      if (init.method === "GET") return Response.json(report);
      delete terminal.policyReport;
      return Response.json(terminal, { status: 202 });
    });
    let notified = false;
    const result = client.assessments.evaluate(behavior.artifact, {
      onComplete() {
        notified = true;
      },
    });
    if (Object.keys(change).length) {
      await assert.rejects(
        result,
        (error) =>
          error instanceof ProtocolError &&
          hasSubmission(error) &&
          error.submissionId === id,
      );
      assert.equal(notified, false);
    } else {
      assert.equal((await result).verdict, "satisfied");
      assert.equal(notified, true);
    }
    assert.deepEqual(calls, [
      "POST /v1/submissions",
      "GET /v1/submissions/" + id + "/policy-report",
    ]);
  }
});

test("invalid completion callbacks fail before any gateway request", async () => {
  const { client, calls, id } = behaviorClient(() => {
    throw new Error("Unexpected gateway call");
  });
  const handle = client.submissions.get(id);
  for (const onComplete of [false, "notify", {}]) {
    const options = { onComplete };
    await assert.rejects(client.assessments.run(behavior.artifact, options), TypeError);
    await assert.rejects(
      client.assessments.evaluate(behavior.artifact, options),
      TypeError,
    );
    await assert.rejects(handle.waitForCompletion(options), TypeError);
    await assert.rejects(handle.fetch(options), TypeError);
  }
  assert.deepEqual(calls, []);
});

test("assessment deadlines independently bound the upload and status reads", async () => {
  const accepted = fixture(behavior["polling-resume"].receipt);
  const upload = { content: new Uint8Array([1]) };
  const client = requestBudgetClient();
  await assert.rejects(
    client.assessments.run(upload, { deadlineMs: 50 }),
    (error) =>
      error instanceof AmbiguousSubmissionError && error.cause.name === "TimeoutError",
  );
  await assert.rejects(
    client.assessments.run(behavior.artifact, { pollMs: 1, deadlineMs: 2000 }),
    (error) =>
      error instanceof RequestTimeoutError &&
      error.submissionId === accepted.id &&
      error.submission.status === "accepted",
  );
  for (const invalid of [0, -1, NaN, Infinity, 2147483648]) {
    await assert.rejects(
      client.assessments.run(behavior.artifact, { deadlineMs: invalid }),
      /polling bounds/,
    );
  }
});

test("an unusable receipt never notifies the assessment callback", async () => {
  for (const [status, body, header] of unusableReceipts()) {
    const { client, calls } = behaviorClient(
      () => new Response(body, { status, headers: { Location: header } }),
    );
    const seen = [];
    await assert.rejects(
      client.assessments.run(behavior.artifact, {
        onComplete: (result) => seen.push(result),
      }),
      (error) => {
        assert.ok(error instanceof AmbiguousSubmissionError);
        assert.ok(error.cause instanceof ProtocolError);
        assert.equal(hasSubmission(error), false);
        assert.equal("submissionId" in error, false);
        assert.equal("receiptId" in error, false);
        return true;
      },
    );
    assert.deepEqual(calls, ["POST /v1/submissions"]);
    assert.deepEqual(seen, []);
  }
});

test("assessments reject receipt IDs containing dot segments", async () => {
  for (const id of [".", ".."]) {
    const { client, calls } = behaviorClient(() =>
      Response.json(
        { ...fixture(behavior["polling-resume"].receipt), id },
        { status: 202 },
      ),
    );
    await assert.rejects(
      client.assessments.run(behavior.artifact, { pollMs: 1 }),
      (error) => error instanceof AmbiguousSubmissionError && !error.submissionId,
    );
    assert.deepEqual(calls, ["POST /v1/submissions"]);
  }
});

test("health, ready and assessment verdict", async () => {
  const calls = [];
  const health = { status: "ok", instanceId: "gateway", version: "1" };
  const replies = [
    Response.json(health),
    Response.json({ status: "unavailable" }, { status: 503 }),
    Response.json(fixture("cases/02-clean-package.terminal.json"), {
      status: 202,
      headers: {
        Location:
          "/v1/submissions/" + fixture("cases/02-clean-package.terminal.json").id,
      },
    }),
    Response.json(fixture("cases/02-clean-package.policy-report.json")),
  ];
  const sdk = new ScintxClient({
    baseUrl: "http://gateway/prefix",
    maxRetries: 0,
    fetch: async (url, init) => {
      calls.push(init.method + " " + new URL(url).pathname);
      return replies.shift();
    },
  });
  assert.deepEqual(await sdk.health(), health);
  await assert.rejects(
    sdk.ready(),
    (e) => e instanceof HttpStatusError && e.status === 503,
  );
  const result = await sdk.assessments.evaluate({ purl: "pkg:npm/left-pad@1.3.0" });
  assert.equal(result.verdict, "satisfied");
  assert.equal(result.verdict, result.policyReport.policyVerdict);
  assert.deepEqual(calls.slice(0, 2), ["GET /prefix/healthz", "GET /prefix/readyz"]);
});

test("evaluate notifies with the full assessment and preserves unfamiliar verdicts", async () => {
  const terminal = fixture("cases/02-clean-package.terminal.json");
  const report = {
    ...fixture("cases/02-clean-package.policy-report.json"),
    policyVerdict: "waived",
    evidenceStatus: "sparse",
    extra: 1,
  };
  terminal.policyReport = report;
  terminal.policyVerdict = report.policyVerdict;
  terminal.evidenceStatus = report.evidenceStatus;
  const receipt = () =>
    Response.json(terminal, {
      status: 202,
      headers: { Location: "/v1/submissions/" + terminal.id },
    });
  const { sdk, calls } = replyClient(receipt, report);
  const notified = [];
  const result = await sdk.assessments.evaluate(
    { purl: "pkg:npm/left-pad@1.3.0" },
    {
      async onComplete(assessment) {
        assert.equal(calls.at(-1), `GET /v1/submissions/${terminal.id}/policy-report`);
        notified.push(assessment);
      },
    },
  );
  assert.equal(notified.length, 1);
  assert.equal(notified[0], result);
  const { submission, policyReport } = result;
  assert.equal(submission.status, "completed");
  assert.equal(policyReport.policyVerdict, "waived");
  assert.equal(result.verdict, "waived");
  assert.equal(policyReport.evidenceStatus, "sparse");
  assert.equal(policyReport.extra, 1);
  assert.deepEqual(calls, [
    "POST /v1/submissions",
    `GET /v1/submissions/${terminal.id}/policy-report`,
  ]);
});
