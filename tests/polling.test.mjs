// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  AmbiguousSubmissionError,
  GatewayError,
  PollTimeoutError,
  RequestTimeoutError,
  ScintxClient,
  HttpStatusError,
  TransportError,
  UnsupportedStateError,
  hasSubmission,
} from "@eclipse-scintx/sdk";
import { fixture, behavior } from "./client-test-support.mjs";

const id = "submission-0123456789abcdef0123456789abcdef";
const artifact = { purl: "pkg:npm/example@1.0.0" };
const provider = {
  id: "report-run",
  provider: "osv",
  providerRunId: "run",
  adapterVersion: "1.0.0",
  schemaVersion: "1",
  providerVerdict: null,
  capabilities: {},
};
function submission(status) {
  const reason = {
    completed: "all_providers_completed",
    partial: "partial_provider_failure",
    failed: "all_providers_failed",
  }[status];
  return {
    schemaVersion: "1",
    id,
    artifact,
    acceptedAt: "2026-11-30T12:00:00Z",
    status,
    ...(reason ? { reason, completedAt: "2026-11-30T12:01:00Z" } : {}),
    ...(status === "partial" ? { reports: [provider] } : {}),
    ...(status === "failed" ? { error: "submission execution failed" } : {}),
  };
}

function gateway(...observations) {
  const calls = [];
  const client = new ScintxClient({
    baseUrl: "http://gateway",
    maxRetries: 0,
    fetch: async (url, options) => {
      calls.push(options.method + " " + new URL(url).pathname);
      assert.ok(observations.length, "unexpected gateway request");
      const next = observations.shift();
      return next instanceof Response
        ? next
        : Response.json(next, {
            status: options.method === "POST" ? 202 : 200,
          });
    },
  });
  return { client, calls };
}

const getPath = "GET /v1/submissions/" + id;

test("shared behavior: polling-resume", async () => {
  const scenario = behavior["polling-resume"];
  const receipt = fixture(scenario.receipt);
  const problem = fixture("cases/policy-report-not-found.problem.json");
  const responses = [
    Response.json(receipt, { status: 202 }),
    Response.json({ ...receipt, status: "running" }),
    Response.json(fixture(behavior.terminal)),
    Response.json(fixture(behavior.policyReport)),
    Response.json(problem, { status: problem.status }),
  ];
  const calls = [];
  const config = {
    baseUrl: "http://gateway",
    fetch: async (url, init) => {
      calls.push(init.method + " " + new URL(url).pathname);
      return responses.shift();
    },
  };

  const client = new ScintxClient(config);
  const created = await client.submissions.create(behavior.artifact);
  const savedId = created.id;
  assert.equal(savedId, receipt.id);
  const restarted = new ScintxClient(config);
  const handle = restarted.submissions.get(savedId);
  assert.equal(calls.length, scenario.createCount);
  const seen = [];
  const options = {
    pollMs: 1,
    onComplete(snapshot) {
      seen.push(snapshot);
    },
  };
  const result = await handle.waitForCompletion(options);
  assert.equal(result.id, savedId);
  assert.equal(result.status, scenario.expectedStatus);
  assert.equal(seen.length, 1);
  assert.equal(seen[0], result);
  const policy = await handle.fetchPolicyReport();
  assert.equal(policy.submissionId, savedId);
  assert.equal(policy.policyVerdict, scenario.expectedVerdict);
  assert.deepEqual(policy, result.policyReport);

  const missing = "submission-" + "b".repeat(32);
  await assert.rejects(
    restarted.submissions.get(missing).waitForCompletion(options),
    (error) => {
      assert.ok(error instanceof HttpStatusError);
      assert.equal(error.status, 404);
      assert.deepEqual(error.problem, problem);
      assert.equal(error.submissionId, missing);
      assert.equal(hasSubmission(error), false);
      assert.equal(Object.hasOwn(error, "submission"), false);
      return true;
    },
  );
  const cause = Object.freeze({ reason: "stop" });
  const signal = AbortSignal.abort(cause);
  for (const bound of [handle, created]) {
    await assert.rejects(bound.waitForCompletion({ ...options, signal }), (error) => {
      assert.equal(error.name, "AbortError");
      assert.equal(error.cause, cause);
      assert.equal(error.submissionId, savedId);
      assert.equal(hasSubmission(error), bound === created);
      assert.deepEqual(error.submission, bound === created ? receipt : undefined);
      return true;
    });
  }
  assert.equal(seen.length, 1);
  const read = "GET /v1/submissions/";
  assert.deepEqual(calls, [
    "POST /v1/submissions",
    read + savedId,
    read + savedId,
    read + savedId + "/policy-report",
    read + missing,
  ]);
});

test("resumed-deadline", async () => {
  const calls = [];
  const client = new ScintxClient({
    baseUrl: "http://gateway",
    timeoutMs: 2000,
    maxRetries: 0,
    fetch: async (url, options) => {
      calls.push(options.method + " " + new URL(url).pathname);
      await sleep(500, undefined, { signal: options.signal });
      return Response.json(submission("completed"));
    },
  });
  let notified = false;
  await assert.rejects(
    client.submissions.get(id).waitForCompletion({
      deadlineMs: 100,
      onComplete() {
        notified = true;
      },
    }),
    (error) => {
      assert.ok(error instanceof PollTimeoutError, "Unexpected " + error.name);
      assert.equal(error.submissionId, id);
      assert.equal(Object.hasOwn(error, "submission"), false);
      assert.equal(hasSubmission(error), false);
      assert.equal(error.cause.name, "TimeoutError");
      return true;
    },
  );
  assert.equal(notified, false);
  assert.deepEqual(calls, [getPath]);
});

test("invalid-polling-bounds", async (t) => {
  const { client, calls } = gateway();
  const job = client.submissions.get("submission-" + "1".repeat(32));
  const seen = [];
  for (const [deadlineMs, pollMs] of [
    [0, 1],
    [100, 0],
  ]) {
    await assert.rejects(
      job.waitForCompletion({
        deadlineMs,
        pollMs,
        onComplete: (snapshot) => seen.push(snapshot),
      }),
      RangeError,
    );
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(seen, []);

  const timeout = t.mock.method(AbortSignal, "timeout");
  const sleepTimer = t.mock.method(globalThis, "setTimeout");
  const defaults = gateway(
    submission("accepted"),
    submission("running"),
    submission("completed"),
  );
  const completed = await defaults.client.submissions.get(id).waitForCompletion();
  assert.equal(completed.status, "completed");
  assert.deepEqual(
    timeout.mock.calls.map((call) => call.arguments[0]),
    [30000, 10000, 10000, 10000],
  );
  assert.deepEqual(
    sleepTimer.mock.calls.map((call) => call.arguments[1]),
    [150, 210],
  );
});

test("a request timeout or caller cancellation retains its own cause on the first read", async () => {
  const caller = new AbortController();
  const reason = new globalThis.DOMException("Caller timeout", "TimeoutError");
  const calls = [];
  const client = new ScintxClient({
    baseUrl: "http://gateway",
    timeoutMs: 100,
    maxRetries: 0,
    fetch: async (url, options) => {
      calls.push(options.method + " " + new URL(url).pathname);
      if (calls.length === 2) caller.abort(reason);
      await sleep(500, undefined, { signal: options.signal });
      return Response.json(submission("completed"));
    },
  });
  const job = client.submissions.get(id);
  const options = { deadlineMs: 2000, onComplete: assert.fail };
  await assert.rejects(job.waitForCompletion(options), (error) => {
    assert.ok(error instanceof RequestTimeoutError);
    assert.equal(error instanceof TransportError, false);
    assert.equal(error.submissionId, id);
    assert.equal(hasSubmission(error), false);
    assert.equal(error.cause.name, "TimeoutError");
    return true;
  });
  await assert.rejects(
    job.waitForCompletion({ ...options, signal: caller.signal }),
    (error) => {
      assert.equal(error.name, "AbortError");
      assert.equal(error.cause, reason);
      assert.equal(error.submissionId, id);
      assert.equal(hasSubmission(error), false);
      return true;
    },
  );
  assert.deepEqual(calls, [getPath, getPath]);
});

test("a hung read ends when the request times out or the caller aborts", async (t) => {
  for (const kind of ["timeout", "abort"]) {
    const timer = new AbortController();
    const caller = new AbortController();
    const timeout = t.mock.method(AbortSignal, "timeout", () => timer.signal);
    const reason =
      kind === "timeout"
        ? new DOMException("Timer fired", "TimeoutError")
        : new Error("stop");
    const calls = [];
    const client = new ScintxClient({
      baseUrl: "http://gateway",
      timeoutMs: 100,
      maxRetries: 0,
      fetch: (url, { method, signal }) =>
        // Never respond. Only the signal given to fetch can end this read.
        new Promise((_resolve, reject) => {
          calls.push(method + " " + new URL(url).pathname);
          signal.addEventListener("abort", () => reject(signal.reason));
          (kind === "timeout" ? timer : caller).abort(reason);
        }),
    });
    await assert.rejects(
      client.submissions.get(id).fetch({
        signal: caller.signal,
        onComplete: assert.fail,
      }),
      (error) => {
        if (kind === "timeout") assert.ok(error instanceof RequestTimeoutError, error);
        else assert.equal(error.name, "AbortError");
        assert.equal(error.cause, reason);
        assert.equal(error.submissionId, id);
        return true;
      },
    );
    assert.deepEqual(
      timeout.mock.calls.map((call) => call.arguments[0]),
      [100],
    );
    assert.deepEqual(calls, [getPath]);
    timeout.mock.restore();
  }
});

test("aborting during a polling sleep ends the wait without another read", async (t) => {
  const { client, calls } = gateway(submission("running"));
  const caller = new AbortController();
  const reason = new Error("stop");
  const schedule = globalThis.setTimeout;
  const delays = [];
  let woke = false;
  t.mock.method(globalThis, "setTimeout", (run, delay) => {
    delays.push(delay);
    // Abort once the sleep is listening, before its timer can fire.
    queueMicrotask(() => caller.abort(reason));
    return schedule(() => {
      woke = true;
      run();
    }, 0);
  });
  await assert.rejects(
    client.submissions.get(id).waitForCompletion({
      signal: caller.signal,
      pollMs: 1000,
      onComplete: assert.fail,
    }),
    (error) => {
      assert.equal(error.name, "AbortError");
      assert.equal(error.cause, reason);
      assert.deepEqual(error.submission, submission("running"));
      return true;
    },
  );
  assert.equal(woke, false, "The sleep ran to its end after the abort");
  assert.deepEqual(delays, [1000]);
  assert.deepEqual(calls, [getPath]);
});

test("a handle fetch observes one status, calling back only for PR #107 terminal states", async () => {
  for (const status of [
    "accepted",
    "running",
    "deferred",
    "future",
    "completed",
    "partial",
    "failed",
  ]) {
    const { client, calls } = gateway(submission(status));
    const observed = [];
    const result = await client.submissions.get(id).fetch({
      async onComplete(snapshot) {
        await new Promise((resolve) => setImmediate(resolve));
        observed.push(snapshot);
      },
    });
    assert.deepEqual(calls, [getPath]);
    assert.deepEqual(result, submission(status));
    if (["completed", "partial", "failed"].includes(status)) {
      assert.equal(observed.length, 1);
      assert.equal(observed[0], result);
    } else {
      assert.equal(observed.length, 0);
    }
  }
});

test("wait uses the receipt, reads status only, and awaits one terminal callback", async () => {
  for (const status of ["completed", "partial", "failed"]) {
    const { client, calls } = gateway(
      submission("accepted"),
      submission("running"),
      submission(status),
    );
    const handle = await client.submissions.create(artifact);
    const observed = [];
    const result = await handle.waitForCompletion({
      pollMs: 1,
      async onComplete(snapshot) {
        await new Promise((resolve) => setImmediate(resolve));
        observed.push(snapshot);
      },
    });
    assert.deepEqual(calls, ["POST /v1/submissions", getPath, getPath]);
    assert.deepEqual(result, submission(status));
    assert.equal(observed.length, 1);
    assert.equal(observed[0], result);
  }
});

test("a terminal receipt needs no GET and a rebound handle reads immediately", async () => {
  const { client, calls } = gateway(submission("completed"), submission("partial"));
  const handle = await client.submissions.create(artifact);
  const first = await handle.waitForCompletion();
  assert.deepEqual(first, handle.acceptedSnapshot);
  assert.notEqual(first, handle.acceptedSnapshot);
  first.artifact.purl = "pkg:npm/changed@1";
  assert.deepEqual(await handle.waitForCompletion(), submission("completed"));
  assert.deepEqual(calls, ["POST /v1/submissions"]);
  const result = await client.submissions
    .get(id)
    .waitForCompletion({ pollMs: 60000, deadlineMs: 1000 });
  assert.equal(result.status, "partial");
  assert.deepEqual(calls, ["POST /v1/submissions", getPath]);
});

test("shared behavior: receipt-isolation", async () => {
  const completed = submission("completed");
  const terminal = gateway(completed);
  const created = await terminal.client.submissions.create(artifact);
  created.acceptedSnapshot.status = "failed";
  const first = await created.waitForCompletion();
  assert.deepEqual(first, completed);
  first.artifact.purl = "pkg:npm/mutated";
  assert.deepEqual(await created.waitForCompletion(), completed);
  assert.deepEqual(terminal.calls, ["POST /v1/submissions"]);
  const { client, calls } = gateway(submission("accepted"), submission("completed"));
  const handle = await client.submissions.create(artifact);
  Object.assign(handle.acceptedSnapshot, {
    status: "failed",
    completedAt: "2026-11-30T12:01:00Z",
    reason: "all_providers_failed",
    error: "edited locally",
  });
  handle.acceptedSnapshot.artifact.purl = "pkg:npm/changed@1";
  const observed = [];
  const result = await handle.waitForCompletion({
    pollMs: 1,
    onComplete(snapshot) {
      observed.push(snapshot.status);
    },
  });
  assert.deepEqual(calls, ["POST /v1/submissions", getPath]);
  assert.equal(result.status, "completed");
  assert.equal(result.artifact.purl, "pkg:npm/example@1.0.0");
  assert.deepEqual(observed, ["completed"]);
});

test("shared behavior: terminal-deadline", async (t) => {
  let now = 0;
  t.mock.method(globalThis.performance, "now", () => now);
  const terminal = submission("completed");
  for (const elapsed of [999, 1000]) {
    let calls = 0;
    const client = new ScintxClient({
      baseUrl: "https://gateway.example",
      fetch: async () => {
        calls++;
        now += elapsed;
        return Response.json(terminal, { status: 202 });
      },
    });
    const seen = [];
    const result = client.assessments.run(artifact, {
      deadlineMs: 1000,
      onComplete: (snapshot) => seen.push(snapshot.id),
    });
    if (elapsed < 1000) {
      assert.deepEqual(await result, terminal);
      assert.deepEqual(seen, [id]);
    } else {
      await assert.rejects(result, (error) => {
        assert.ok(error instanceof PollTimeoutError);
        assert.ok(hasSubmission(error));
        assert.equal(error.submissionId, id);
        assert.deepEqual(error.submission, terminal);
        return true;
      });
      assert.deepEqual(seen, []);
    }
    assert.equal(calls, 1);
  }
});

test("shared behavior: timeout-precedence", async (t) => {
  let now = 0;
  t.mock.method(globalThis.performance, "now", () => now);
  let slowValidation = false;
  const iso = Date.prototype.toISOString;
  t.mock.method(Date.prototype, "toISOString", function () {
    if (slowValidation) now += 300;
    return iso.call(this);
  });
  for (const [timeoutMs, deadlineMs, expected] of [
    [100, 200, RequestTimeoutError],
    [200, 100, PollTimeoutError],
    [100, 100, PollTimeoutError],
  ]) {
    const calls = [];
    const client = new ScintxClient({
      baseUrl: "https://gateway.example",
      timeoutMs,
      fetch: async (_url, init) => {
        calls.push(init.method);
        if (!slowValidation) now += 300;
        return Response.json(submission("completed"));
      },
    });
    const options = { deadlineMs, onComplete: assert.fail };
    for (const input of [
      {
        get purl() {
          now += 300;
          return artifact.purl;
        },
      },
      {
        get content() {
          now += 300;
          return new Uint8Array([1]);
        },
      },
    ]) {
      await assert.rejects(client.assessments.run(input, options), (error) => {
        assert.ok(error instanceof expected, error.name);
        assert.equal(error.submissionId, undefined);
        assert.equal(hasSubmission(error), false);
        return true;
      });
    }
    assert.deepEqual(calls, []);
    for (slowValidation of [false, true]) {
      await assert.rejects(
        client.submissions.get(id).waitForCompletion(options),
        (error) => {
          assert.ok(error instanceof expected, error.name);
          assert.equal(error.submissionId, id);
          assert.equal(hasSubmission(error), false);
          return true;
        },
      );
    }
    assert.deepEqual(calls, ["GET", "GET"]);
  }
});

test("an assessment deadline before dispatch has no submission ID", async (t) => {
  let now = 0;
  t.mock.method(globalThis.performance, "now", () => now);
  const { client, calls } = gateway();
  const input = {
    get purl() {
      now = 1000;
      return artifact.purl;
    },
  };
  await assert.rejects(
    client.assessments.run(input, { deadlineMs: 1000, onComplete: assert.fail }),
    (error) => {
      assert.ok(error instanceof PollTimeoutError);
      assert.equal(Object.hasOwn(error, "submissionId"), false);
      assert.equal(Object.hasOwn(error, "submission"), false);
      assert.equal(hasSubmission(error), false);
      return true;
    },
  );
  assert.deepEqual(calls, []);
});

test("workflow cancellation never throws the caller's error as a gateway failure", async () => {
  const { client, calls } = gateway();
  const reason = Object.freeze(new TransportError("stop"));
  for (const operation of ["run", "evaluate"]) {
    for (const beforeCall of [true, false]) {
      const controller = new AbortController();
      if (beforeCall) controller.abort(reason);
      const input = {
        get purl() {
          controller.abort(reason);
          return artifact.purl;
        },
      };
      await assert.rejects(
        client.assessments[operation](input, {
          signal: controller.signal,
          onComplete: assert.fail,
        }),
        (error) => {
          assert.equal(error.name, "AbortError");
          assert.equal(error.cause, reason);
          assert.equal(error instanceof GatewayError, false);
          assert.equal(hasSubmission(error), false);
          return true;
        },
      );
    }
  }
  assert.deepEqual(calls, []);
});

test("polling errors have stable diagnostic names", () => {
  assert.equal(new PollTimeoutError(id).name, "PollTimeoutError");
  assert.equal(
    new UnsupportedStateError({ id, status: "unknown" }).name,
    "UnsupportedStateError",
  );
});

test("status reads and receipt-based waits reject missing, empty and non-string states", async () => {
  let notifications = 0;
  const onComplete = () => {
    notifications++;
  };
  for (const status of [undefined, "", null, 123]) {
    const { client, calls } = gateway(submission(status), submission(status));
    await assert.rejects(
      client.submissions.get(id).fetch({ onComplete }),
      /invalid submission status/,
    );
    await assert.rejects(
      client.submissions.create(artifact),
      (error) =>
        error instanceof AmbiguousSubmissionError &&
        /invalid submission status/.test(error.cause?.message),
    );
    assert.deepEqual(calls, [getPath, "POST /v1/submissions"]);
  }
  assert.equal(notifications, 0);
});

test("completion polling caps the first sleep at two seconds", async (t) => {
  const delays = [];
  const schedule = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (run, delay) => {
    delays.push(delay);
    return schedule(run, 0);
  });
  const { client } = gateway(
    submission("running"),
    submission("running"),
    submission("completed"),
  );
  const handle = client.submissions.get(id);
  await handle.waitForCompletion({ pollMs: 60000 });
  assert.deepEqual(delays, [2000, 2000]);
});

test("unknown states, mismatched IDs, failed reads and cancellation never notify", async () => {
  let notifications = 0;
  const onComplete = () => {
    notifications++;
  };
  for (const method of ["fetch", "waitForCompletion"]) {
    const { client, calls } = gateway(
      { ...submission("completed"), id: "wrong" },
      Response.json({}, { status: 503 }),
    );
    const handle = client.submissions.get(id);
    await assert.rejects(handle[method]({ onComplete }), /different submission ID/);
    await assert.rejects(handle[method]({ onComplete }), HttpStatusError);
    await assert.rejects(handle[method]({ onComplete, signal: AbortSignal.abort() }), {
      name: "AbortError",
    });
    assert.deepEqual(calls, [getPath, getPath]);
  }
  const { client } = gateway(submission("deferred"), submission("accepted"));
  const handle = client.submissions.get(id);
  await assert.rejects(handle.waitForCompletion({ onComplete }), (error) => {
    assert.ok(error instanceof UnsupportedStateError);
    assert.match(error.message, /Unknown submission state/);
    assert.equal(error.submissionId, id);
    assert.ok(hasSubmission(error));
    assert.deepEqual(error.submission, submission("deferred"));
    return true;
  });
  await assert.rejects(
    handle.waitForCompletion({ onComplete, deadlineMs: 30, pollMs: 1000 }),
    (error) => {
      assert.ok(error instanceof PollTimeoutError);
      assert.equal(error.submissionId, id);
      assert.ok(hasSubmission(error));
      assert.deepEqual(error.submission, submission("accepted"));
      assert.equal(error.cause.name, "TimeoutError");
      return true;
    },
  );
  assert.equal(notifications, 0);
});

test("callback failures propagate unchanged, even after the wait budget expires", async () => {
  for (const method of ["fetch", "waitForCompletion"]) {
    const { client, calls } = gateway(submission("completed"), submission("failed"));
    const handle = client.submissions.get(id);
    const failure = new Error("registry failed");
    await assert.rejects(
      handle[method]({
        onComplete() {
          throw failure;
        },
      }),
      (e) => e === failure,
    );
    await assert.rejects(
      handle[method]({
        deadlineMs: 30,
        async onComplete() {
          await new Promise((resolve) => setTimeout(resolve, 60));
          throw failure;
        },
      }),
      (e) => e === failure,
    );
    assert.deepEqual(calls, [getPath, getPath]);
  }
});
