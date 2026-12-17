// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PolicyReportPendingError,
  ProtocolError,
  HttpStatusError,
  hasViolation,
  parsePolicyReport,
} from "@eclipse-scintx/sdk";
import {
  fixture,
  behavior,
  behaviorClient,
  replyClient,
} from "./client-test-support.mjs";

test("shared behavior: pending-policy-retry-default", async () => {
  const scenario = behavior["pending-policy-retry-default"];
  const { client, calls, id } = behaviorClient(() =>
    Response.json({ title: "report_not_ready" }, { status: scenario.status }),
  );
  await assert.rejects(client.submissions.get(id).fetchPolicyReport(), (error) => {
    assert.ok(error instanceof PolicyReportPendingError);
    assert.equal(error.retryAfterMs, scenario.retryAfterMs);
    return true;
  });
  assert.deepEqual(calls, ["GET /v1/submissions/" + id + "/policy-report"]);
});

const problemReply =
  (status, body, headers = {}) =>
  () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/problem+json", ...headers },
    });

test("policy report not ready", async () => {
  const id = "submission-0123456789abcdef0123456789abcdef";
  const body = fixture("cases/policy-report-not-ready.problem.json");
  let { sdk, calls } = replyClient(problemReply(body.status, body));
  await assert.rejects(
    sdk.submissions.get(id).fetchPolicyReport(),
    (e) =>
      e instanceof PolicyReportPendingError &&
      e.retryAfterMs === 1000 &&
      e.submissionId === id &&
      e.cause?.problem?.title === "report_not_ready",
  );
  assert.deepEqual(calls, [`GET /v1/submissions/${id}/policy-report`]);
  ({ sdk } = replyClient(problemReply(body.status, body, { "Retry-After": "3" })));
  await assert.rejects(
    sdk.submissions.get(id).fetchPolicyReport(),
    (e) => e instanceof PolicyReportPendingError && e.retryAfterMs === 3000,
  );
});

test("policy report not found", async () => {
  const id = "submission-0123456789abcdef0123456789abcdef";
  const problem = fixture("cases/policy-report-not-found.problem.json");
  let { sdk } = replyClient(problemReply(problem.status, problem));
  await assert.rejects(
    sdk.submissions.get(id).fetchPolicyReport(),
    (e) =>
      e instanceof HttpStatusError &&
      !(e instanceof PolicyReportPendingError) &&
      e.status === 404 &&
      e.problem.title === "not_found",
  );
  const other = fixture("cases/02-clean-package.policy-report.json");
  ({ sdk } = replyClient(other));
  await assert.rejects(sdk.submissions.get(id).fetchPolicyReport(), ProtocolError);
});

test("clean result is distinct from missing evidence", () => {
  const report = (name) => {
    const raw = fixture(`cases/${name}.policy-report.json`);
    return parsePolicyReport(raw, raw.submissionId);
  };
  const clean = report("02-clean-package");
  assert.equal(clean.policyVerdict, "satisfied");
  assert.equal(clean.evidenceStatus, "complete");
  assert.equal(clean.unresolvedRules, undefined);
  assert.deepEqual(clean.violations, []);
  for (const name of ["09-digest-sha256", "11-content-upload"]) {
    const unscanned = report(name);
    assert.equal(unscanned.policyVerdict, "undetermined");
    assert.equal(unscanned.evidenceStatus, "unavailable");
    assert.ok(unscanned.unresolvedRules.length > 0);
  }
  const failed = report("63-both-500-failed");
  assert.equal(failed.policyVerdict, "violated");
  assert.equal(failed.evidenceStatus, "unavailable");
  assert.ok(hasViolation(failed, "provider-run-incomplete"));
  assert.ok(failed.unresolvedRules.length > 0);
});

test("policy evidence status matches the other SDKs", () => {
  const raw = fixture("cases/50-oss-401-partial.policy-report.json");
  const report = parsePolicyReport(raw, raw.submissionId);
  const refs = report.violations.flatMap((v) => v.matches.flatMap((m) => m.evidence));
  assert.ok(refs.length > 0);
  for (const ref of refs) {
    assert.equal(ref.type, "providerRun");
    assert.ok(ref.status && ref.errorCode);
    assert.equal(ref.capability, undefined);
    assert.equal(ref.findingId, undefined);
  }
});
