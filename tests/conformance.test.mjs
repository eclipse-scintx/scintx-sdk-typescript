// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ScintxClient,
  HttpStatusError,
  evidence,
  hasAnnotation,
  hasViolation,
  parseSubmission,
} from "@eclipse-scintx/sdk";
import { fixture, replyClient } from "./client-test-support.mjs";

const manifest = fixture("manifest.json");
const terminalCases = manifest.cases.filter((c) => c.terminal);
// Citations recorded per case. Cases not listed trigger no rules.
const citationCounts = {
  "01-readme-lodash": 2,
  "50-oss-401-partial": 1,
  "63-both-500-failed": 2,
};

for (const scenario of manifest.cases) {
  test("shared M2 workflow: " + scenario.name, async () => {
    const calls = [];
    const receipt = fixture(scenario.receipt);
    const terminal = scenario.terminal && fixture(scenario.terminal);
    const input = scenario.input.artifact ?? {
      content: Buffer.from(scenario.input.contentBase64, "base64"),
      filename: scenario.input.filename,
      mediaType: scenario.input.mediaType,
    };
    const client = new ScintxClient({
      baseUrl: "http://gateway/api",
      token: "test-token",
      allowInsecureHttp: true,
      fetch: async (url, init) => {
        const path = new URL(url).pathname;
        assert.equal(init.headers.Authorization, "Bearer test-token");
        calls.push(init.method + " " + path);
        if (init.method === "GET") return Response.json(terminal);
        if (scenario.input.artifact)
          assert.deepEqual(JSON.parse(init.body), scenario.input);
        else {
          const part = init.body.get("content");
          assert.ok(init.body instanceof FormData);
          assert.deepEqual([...init.body.keys()], ["content"]);
          assert.equal(part.name, input.filename);
          assert.equal(part.type, input.mediaType);
          assert.equal(
            Buffer.from(await part.arrayBuffer()).toString("base64"),
            scenario.input.contentBase64,
          );
        }
        const headers = receipt.id ? { Location: "/v1/submissions/" + receipt.id } : {};
        return Response.json(receipt, { status: scenario.httpStatus, headers });
      },
    });
    if (!terminal) {
      await assert.rejects(
        client.submissions.create(input),
        (err) => err instanceof HttpStatusError && err.status === 422,
      );
      assert.deepEqual(calls, ["POST /api/v1/submissions"]);
      return;
    }
    const notified = [];
    const final = await client.assessments.run(input, {
      pollMs: 1,
      onComplete: (s) => {
        notified.push(s);
      },
    });
    assert.deepEqual(final, terminal);
    assert.equal(final.status, scenario.status);
    assert.equal(notified.length, 1);
    assert.equal(notified[0], final);
    assert.deepEqual(calls, [
      "POST /api/v1/submissions",
      "GET /api/v1/submissions/" + receipt.id,
    ]);
  });
}

for (const c of terminalCases) {
  test(`policy report ${c.name} reads ${c.expectedPolicyVerdict}/${c.expectedEvidenceStatus}`, async () => {
    const terminal = fixture(c.terminal);
    const report = fixture(c.policyReport);
    const { sdk, calls } = replyClient(report);
    const got = await sdk.submissions.get(terminal.id).fetchPolicyReport();
    assert.equal(got.policyVerdict, c.expectedPolicyVerdict);
    assert.equal(got.evidenceStatus, c.expectedEvidenceStatus);
    assert.equal(got.evaluationStatus, "completed");
    assert.equal(got.submissionId, terminal.id);
    assert.deepEqual(got, terminal.policyReport);
    assert.deepEqual(got.policy, terminal.policy);
    assert.deepEqual(calls, [`GET /v1/submissions/${terminal.id}/policy-report`]);
    // Every rule match cites provider evidence that exists in the snapshot.
    const findings = new Set(
      evidence(terminal)
        .findings()
        .map((f) => f.check.provider + "/" + f.finding.id),
    );
    const runs = new Set(terminal.reports.map((r) => r.providerRunId));
    let checked = 0;
    for (const rule of [...got.violations, ...got.annotations]) {
      assert.ok(hasViolation(got, rule.id) || hasAnnotation(got, rule.id));
      for (const match of rule.matches)
        for (const ref of match.evidence) {
          if (ref.type === "finding")
            assert.ok(findings.has(ref.provider + "/" + ref.findingId), rule.id);
          else if (ref.type === "providerRun")
            assert.ok(runs.has(ref.providerRunId) && ref.status, rule.id);
          else continue;
          checked++;
        }
    }
    assert.equal(checked, citationCounts[c.name] ?? 0, "citations checked");
  });
}

test("input details represent the artifact returned by the gateway", () => {
  const purl = parseSubmission(
    fixture("cases/44-ossi4-pypi-dot.terminal.json"),
  ).artifact;
  assert.equal(purl.submittedPurl, "pkg:pypi/ruamel.yaml@0.16.0");
  assert.equal(purl.purl, "pkg:pypi/ruamel-yaml@0.16.0");
  assert.equal(purl.digest, undefined);

  const digest = parseSubmission(
    fixture("cases/09-digest-sha256.terminal.json"),
  ).artifact;
  assert.deepEqual(digest.digest, { algorithm: "sha256", value: "a".repeat(64) });
  assert.equal(digest.contentMeta, undefined);

  const raw = fixture("cases/11-content-upload.terminal.json");
  const upload = parseSubmission(raw).artifact;
  assert.equal(upload.contentMeta.sizeBytes, 16);
  assert.equal(upload.contentMeta.filename, "hello.txt");
  assert.equal(upload.contentMeta.mediaType, "text/plain");
  assert.equal(upload.contentMeta.sha256, raw.artifact.contentMeta.sha256);
  assert.equal(upload.contentMeta.sha256.length, 64);
});
