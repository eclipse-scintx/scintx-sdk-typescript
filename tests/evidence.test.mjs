// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ProtocolError,
  ScintxClient,
  HttpStatusError,
  evidence,
  hasAnnotation,
  hasSubmission,
  hasViolation,
  isEvaluated,
  isKnownSeverity,
  parseAggregateReport,
  parsePolicyReport,
  parseSubmission,
  severityAtLeast,
} from "@eclipse-scintx/sdk";
import { fixture, behavior, behaviorClient } from "./client-test-support.mjs";

test("shared behavior: aggregate-report", async () => {
  const terminal = fixture(behavior.terminal);
  const report = terminal.aggregateReport;
  const path = "/v1/submissions/" + terminal.id + "/aggregate-report";
  const read = (response) => {
    const { client, calls } = behaviorClient(() => response);
    return { handle: client.submissions.get(terminal.id), calls };
  };
  const { handle, calls } = read(Response.json(report));
  assert.deepEqual(calls, []);
  assert.deepEqual(await handle.fetchAggregateReport(), report);
  assert.deepEqual(calls, ["GET " + path]);
  assert.deepEqual(parseSubmission(terminal).aggregateReport, report);
  assert.deepEqual(parseAggregateReport(report, terminal.id), report);

  const incomplete = { ...report };
  delete incomplete.providerRuns;
  const other = { ...report.submission, id: "submission-" + "b".repeat(32) };
  for (const aggregateReport of [
    incomplete,
    { ...report, id: " " },
    { ...report, submission: other },
  ]) {
    const invalid = read(Response.json(aggregateReport));
    assert.throws(
      () => parseAggregateReport(aggregateReport, terminal.id),
      ProtocolError,
    );
    await assert.rejects(invalid.handle.fetchAggregateReport(), ProtocolError);
    assert.deepEqual(invalid.calls, ["GET " + path]);
    assert.throws(
      () => parseSubmission({ ...terminal, aggregateReport }),
      ProtocolError,
    );
  }
  const policyReport = { ...terminal.policyReport, aggregateReportId: "other" };
  assert.throws(() => parseSubmission({ ...terminal, policyReport }), ProtocolError);

  for (const problem of [
    fixture("cases/policy-report-not-found.problem.json"),
    {
      ...fixture("cases/policy-report-not-ready.problem.json"),
      detail: "aggregate report is not ready yet",
    },
  ]) {
    const failure = read(Response.json(problem, { status: problem.status }));
    await assert.rejects(failure.handle.fetchAggregateReport(), (error) => {
      assert.ok(error instanceof HttpStatusError);
      assert.equal(error.status, problem.status);
      assert.deepEqual(error.problem, problem);
      return true;
    });
    assert.deepEqual(failure.calls, ["GET " + path]);
  }
});

test("shared behavior: embedded-policy-mismatch", async () => {
  const terminal = fixture("cases/02-clean-package.terminal.json");
  for (const change of [
    { submissionId: "submission-" + "b".repeat(32) },
    { policyVerdict: "violated" },
    { evidenceStatus: "unavailable" },
  ]) {
    const policyReport = { ...terminal.policyReport, ...change };
    assert.throws(() => parseSubmission({ ...terminal, policyReport }), ProtocolError);
  }

  const report = terminal.policyReport;
  report.extension = { nested: [true] };
  const replies = [
    Response.json(terminal, { status: 202 }),
    Response.json({ ...report, policyVerdict: "violated" }),
    Response.json({ ...report, id: "other" }),
    Response.json({ ...report, extension: { nested: [1] } }),
    Response.json(report),
  ];
  const { client, calls } = behaviorClient(() => replies.shift());
  const handle = await client.submissions.create(behavior.artifact);
  handle.acceptedSnapshot.policyVerdict = "violated";
  handle.acceptedSnapshot.policyReport.id = "other";
  for (let i = 0; i < 3; i++) {
    await assert.rejects(handle.fetchPolicyReport(), (error) => {
      assert.ok(error instanceof ProtocolError);
      assert.ok(hasSubmission(error));
      assert.equal(error.submissionId, terminal.id);
      assert.deepEqual(error.submission, terminal);
      error.submission.policyReport.id = "edited";
      return true;
    });
  }
  assert.deepEqual(await handle.fetchPolicyReport(), report);
  const path = "GET /v1/submissions/" + terminal.id + "/policy-report";
  assert.deepEqual(calls, ["POST /v1/submissions", path, path, path, path]);
});

test("shared behavior: nested-report-field-types", () => {
  const row = fixture("cases/01-readme-lodash.terminal.json");
  const provider = row.reports[0];
  const check = provider.capabilities.vulnerabilities.checks["known-vulnerabilities"];
  assert.ok(check.findings.length);
  for (const status of ["not_evaluated", "errored", "future", "evaluated"]) {
    check.status = status;
    const details = evidence(parseSubmission(row));
    const matches = (c) =>
      c.provider === provider.provider && c.name === "known-vulnerabilities";
    const item = details.checks().find(matches);
    assert.equal(item.providerRunId, provider.providerRunId);
    assert.equal(item.capability, "vulnerabilities");
    assert.equal(item.capabilityStatus, provider.capabilities.vulnerabilities.status);
    assert.equal(item.status, status);
    assert.deepEqual(item.findings, check.findings);
    assert.equal(isEvaluated(check), status === "evaluated");
    assert.equal(item.isEvaluated, status === "evaluated");
    const actionable = details.findings().filter(({ check }) => matches(check));
    for (const pair of actionable) assert.deepEqual(pair.check, item);
    assert.deepEqual(
      actionable.map(({ finding }) => finding),
      status === "evaluated" ? check.findings : [],
    );
  }
  const snapshot = fixture(behavior.terminal);
  const aggregate = snapshot.aggregateReport;
  const run = aggregate.providerRuns[0];
  run.completedAt = null;
  run.reportId = null;
  assert.deepEqual(parseSubmission(snapshot).aggregateReport, aggregate);
  delete run.reportId;
  assert.throws(() => parseSubmission(snapshot), ProtocolError);
  run.reportId = null;
  run.durationMs = -1;
  assert.throws(() => parseSubmission(snapshot), ProtocolError);
  run.durationMs = true;
  assert.throws(() => parseSubmission(snapshot), ProtocolError);
  run.durationMs = 1;
  aggregate.providerReports[0].schemaVersion = "2";
  assert.throws(() => parseSubmission(snapshot), ProtocolError);
});

test("shared behavior: optional-provider-verdict", () => {
  const terminal = fixture(behavior.terminal);
  const report = terminal.reports[0];
  delete report.providerVerdict;
  const parsed = parseSubmission(terminal);
  assert.equal(Object.hasOwn(parsed.reports[0], "providerVerdict"), false);
  for (const verdict of [null, "new-verdict"]) {
    report.providerVerdict = verdict;
    assert.equal(parseSubmission(terminal).reports[0].providerVerdict, verdict);
  }
  report.providerVerdict = 2;
  assert.throws(() => parseSubmission(terminal), ProtocolError);
});

test("direct read errors retain the handle ID and an isolated receipt when available", async () => {
  const receipt = fixture(behavior["polling-resume"].receipt);
  const { client, calls } = behaviorClient((_terminal, init) =>
    init.method === "POST"
      ? Response.json(receipt, { status: 202 })
      : Response.json({ title: "not_found" }, { status: 404 }),
  );
  const created = await client.submissions.create(behavior.artifact);
  const resumed = client.submissions.get(receipt.id);
  for (const handle of [created, resumed]) {
    for (const method of ["fetch", "fetchAggregateReport", "fetchPolicyReport"]) {
      await assert.rejects(handle[method](), (error) => {
        assert.ok(error instanceof HttpStatusError);
        assert.equal(error.status, 404);
        assert.equal(error.submissionId, receipt.id);
        assert.equal(hasSubmission(error), handle === created);
        if (handle === created) {
          assert.deepEqual(error.submission, receipt);
          error.submission.artifact.purl = "edited";
        }
        return true;
      });
    }
  }
  const path = "GET /v1/submissions/" + receipt.id;
  const reads = [path, path + "/aggregate-report", path + "/policy-report"];
  assert.deepEqual(calls, ["POST /v1/submissions", ...reads, ...reads]);
});

test("evidence attributes findings, coverage and severity from the snapshot", () => {
  const lodash = evidence(fixture("cases/01-readme-lodash.terminal.json"));
  const ids = lodash
    .findings()
    .map((f) => `${f.check.provider}:${f.finding.id}:${f.finding.severity}`);
  assert.ok(ids.includes("osv:MAL-2099-0002:critical"));
  assert.ok(ids.includes("ossindex:CVE-2099-0104:high"));
  assert.equal(lodash.highestSeverity(), "critical");
  assert.ok(
    lodash.hasEvaluatedCheck("osv", "vulnerabilities", "known-vulnerabilities"),
  );
  assert.ok(lodash.hasCompleteCoverage());
  for (const provider of ["osv", "ossindex"])
    assert.deepEqual(
      lodash.reportsFor(provider).map((report) => report.provider),
      [provider],
    );
  assert.deepEqual(lodash.reportsFor("other"), []);

  const partial = evidence(fixture("cases/50-oss-401-partial.terminal.json"));
  assert.equal(partial.hasCompleteCoverage(), false);
  assert.equal(
    partial.hasEvaluatedCheck("ossindex", "vulnerabilities", "known-vulnerabilities"),
    false,
  );
  const errored = partial.checks().find((c) => c.provider === "ossindex");
  assert.equal(errored.isEvaluated, false);
  assert.equal(errored.error.code, "authentication_failed");
  assert.deepEqual(errored.findings, []);

  const clean = evidence(fixture("cases/02-clean-package.terminal.json"));
  assert.equal(clean.findings().length, 0);
  assert.equal(clean.highestSeverity(), undefined);
  assert.ok(clean.hasCompleteCoverage());
});

test("each gap in the evidence alone rules out complete coverage", () => {
  const complete = () => fixture("cases/01-readme-lodash.terminal.json");
  assert.equal(evidence(complete()).hasCompleteCoverage(), true);
  for (const [gap, change] of Object.entries({
    "submission not completed": (row) => (row.status = "partial"),
    "no reports": (row) => (row.reports = []),
    "report without capabilities": (row) => (row.reports[0].capabilities = {}),
    "capability not completed": (row) =>
      (row.reports[0].capabilities.threats.status = "partial"),
    "capability without checks": (row) =>
      (row.reports[0].capabilities.threats.checks = {}),
    "check not evaluated": (row) =>
      (row.reports[0].capabilities.threats.checks.extra = {
        status: "not_evaluated",
        findings: [],
      }),
  })) {
    const row = complete();
    change(row);
    assert.equal(evidence(row).hasCompleteCoverage(), false, gap);
  }
});

test("severity ordering never treats unknown or future values as low", () => {
  assert.ok(severityAtLeast("high", "medium"));
  assert.ok(!severityAtLeast("low", "medium"));
  assert.ok(!severityAtLeast("high", "unrecognized"));
  assert.ok(!severityAtLeast("unknown", "info"));
  assert.ok(!severityAtLeast("catastrophic", "info"));
  assert.ok(!isKnownSeverity("unknown"));
});

test("saved snapshots and reports are validated, filtered and summarized", () => {
  const saved = fixture("cases/01-readme-lodash.terminal.json");
  const snapshot = parseSubmission(saved);
  assert.equal(evidence(snapshot).hasFindingAtLeast("critical"), true);
  assert.throws(() => parseSubmission({ ...saved, schemaVersion: "2" }), ProtocolError);

  const report = parsePolicyReport(
    fixture("cases/01-readme-lodash.policy-report.json"),
    snapshot.id,
  );
  assert.ok(hasViolation(report, "known-malware") && !hasViolation(report, "x"));
  assert.ok(hasAnnotation(report, "needs-review") && !hasAnnotation(report, "x"));
  assert.ok(report.id && report.aggregateReportId && report.policy.version);
  const [match] = report.violations[0].matches;
  assert.deepEqual(match.artifact, saved.artifact);
  assert.equal(match.dependencyPath, undefined);
  assert.ok(report.violations[0].description);
  assert.throws(
    () =>
      parsePolicyReport(
        fixture("cases/01-readme-lodash.policy-report.json"),
        "submission-other",
      ),
    ProtocolError,
  );
  const clean = parseSubmission(fixture("cases/02-clean-package.terminal.json"));
  assert.equal(evidence(clean).hasFindingAtLeast("info"), false);
});

test("M2 validates report versions and generated optional response fields before notifying", async () => {
  const row = fixture(behavior.terminal);
  for (const bad of [
    { ...row, attempts: "1" },
    { ...row, artifact: { contentMeta: { sizeBytes: "4" } } },
    { ...row, reports: [{ ...row.reports[0], schemaVersion: "2" }] },
  ]) {
    const handle = new ScintxClient({
      baseUrl: "http://gateway",
      fetch: async () => Response.json(bad),
    }).submissions.get(row.id);
    let callbacks = 0;
    await assert.rejects(
      handle.fetch({
        onComplete: () => {
          callbacks++;
        },
      }),
      ProtocolError,
    );
    assert.equal(callbacks, 0);
  }
});

test("M2 preserves future checks and independently attributed findings and reports gateway errors", async () => {
  const row = fixture(behavior.terminal);
  const finding = {
    id: "shared-advisory",
    type: "new-type",
    title: "example",
    severity: "future",
    tags: ["extension"],
  };
  const read = {
    ...row,
    reports: row.reports.map((report) => ({
      ...report,
      capabilities: {
        ...report.capabilities,
        nextCapability: {
          status: "future",
          checks: {
            customCheck: {
              status: "evaluated",
              findings: [finding],
              custom: true,
            },
          },
        },
      },
    })),
  };
  const responses = [
    Response.json(read),
    Response.json({ title: "Unauthorized", trace: "a" }, { status: 401 }),
    Response.json({ title: "Content Too Large", trace: "b" }, { status: 413 }),
  ];
  const client = new ScintxClient({
    baseUrl: "http://gateway",
    fetch: async () => responses.shift(),
  });
  const fetched = await client.submissions.get(row.id).fetch();
  assert.deepEqual(fetched, read);
  assert.deepEqual(
    fetched.reports.map(
      (r) => r.capabilities.nextCapability.checks.customCheck.findings[0].id,
    ),
    ["shared-advisory", "shared-advisory"],
  );
  await assert.rejects(
    client.submissions.get(row.id).fetch(),
    (e) => e.status === 401 && e.problem.trace === "a",
  );
  await assert.rejects(
    client.submissions.create({ content: new Uint8Array([1]) }),
    (e) => e.status === 413 && e.problem.trace === "b",
  );
  assert.equal(responses.length, 0);
});
