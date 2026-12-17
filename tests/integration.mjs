// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { readFileSync } from "node:fs";
import { ScintxClient, HttpStatusError } from "@eclipse-scintx/sdk";

assert.match(
  import.meta.resolve("@eclipse-scintx/sdk"),
  /\/node_modules\/@eclipse-scintx\/sdk\//,
);

function fixture(file) {
  return JSON.parse(readFileSync(new URL("./fixtures/m2/" + file, import.meta.url)));
}

async function counts() {
  const mock = process.env.SCINTX_REFERENCE_MOCK_URL;
  return mock && (await fetch(mock + "/counts")).json();
}

async function checkCalls(before, expected) {
  if (!before) return;
  const after = await counts();
  for (const provider of ["osv", "ossindex"])
    assert.equal(after[provider] - before[provider], expected[provider], provider);
  assert.equal(after.unmatched, before.unmatched);
}

function evidence(snapshot) {
  return (snapshot.reports ?? [])
    .map(({ provider, adapterVersion, capabilities, providerVerdict }) => ({
      provider,
      adapterVersion,
      capabilities,
      providerVerdict,
    }))
    .sort((a, b) => a.provider.localeCompare(b.provider));
}

async function checkCase(client, scenario) {
  const { input } = scenario;
  const artifact = input.artifact ?? {
    content: Readable.from([Buffer.from(input.contentBase64, "base64")]),
    filename: input.filename,
    mediaType: input.mediaType,
  };
  if (scenario.httpStatus !== 202) {
    await assert.rejects(
      client.submissions.create(artifact),
      (e) => e instanceof HttpStatusError && e.status === scenario.httpStatus,
    );
    return undefined;
  }
  const handle = await client.submissions.create(artifact);
  const callbacks = [];
  const snapshot = await client.submissions.get(handle.id).waitForCompletion({
    deadlineMs: 60000,
    pollMs: 100,
    onComplete: (s) => {
      callbacks.push(s);
    },
  });
  const expected = fixture(scenario.terminal);
  assert.equal(handle.id, handle.acceptedSnapshot.id);
  assert.equal(snapshot.id, handle.id);
  assert.deepEqual(callbacks, [snapshot]);
  assert.equal(callbacks[0], snapshot);
  assert.deepEqual(await client.submissions.get(handle.id).fetch(), snapshot);
  assert.equal(snapshot.status, scenario.status);
  assert.equal(snapshot.status, expected.status);
  assert.deepEqual(snapshot.artifact, expected.artifact);
  assert.deepEqual(evidence(snapshot), evidence(expected));
  assert.ok(snapshot.reports.every((r) => r.providerRunId.includes(handle.id)));
  const aggregate = await handle.fetchAggregateReport();
  assert.deepEqual(aggregate, snapshot.aggregateReport);
  assert.equal(aggregate.submission.id, handle.id);
  const report = await handle.fetchPolicyReport();
  assert.deepEqual(report, snapshot.policyReport);
  assert.equal(report.submissionId, handle.id);
  assert.equal(report.aggregateReportId, aggregate.id);
  assert.equal(report.policyVerdict, scenario.expectedPolicyVerdict);
  assert.equal(report.evidenceStatus, scenario.expectedEvidenceStatus);
  assert.equal(snapshot.policyVerdict, report.policyVerdict);
  assert.equal(snapshot.evidenceStatus, report.evidenceStatus);
  console.log(
    "observation " +
      JSON.stringify({
        case: scenario.name,
        id: handle.id,
        status: snapshot.status,
        policyVerdict: report.policyVerdict,
        evidenceStatus: report.evidenceStatus,
        aggregateReportId: aggregate.id,
        providerReportCount: aggregate.providerReports.length,
      }),
  );
  return handle.id;
}

async function main() {
  const { cases } = fixture("manifest.json");
  const client = new ScintxClient({
    baseUrl: process.env.SCINTX_BASE_URL ?? "http://127.0.0.1:8080",
    token: process.env.SCINTX_TOKEN,
    allowInsecureHttp: process.env.SCINTX_ALLOW_INSECURE_HTTP === "true",
  });
  assert.equal((await client.health()).status, "ok");
  assert.equal((await client.ready()).status, "ready");
  for (const scenario of cases) {
    const before = await counts();
    const id = await checkCase(client, scenario);
    await checkCalls(before, scenario.providerCalls);
    console.log(
      scenario.name,
      scenario.httpStatus,
      scenario.status ?? "rejected",
      ...(id ? [id] : []),
    );
  }

  const clean = fixture("sdk-behavior.json").artifact;
  const first = await client.submissions.create(clean);
  const duplicate = await client.submissions.create(clean);
  assert.notEqual(first.id, duplicate.id);
  for (const job of [first, duplicate]) {
    const result = await job.waitForCompletion({ deadlineMs: 60000 });
    assert.equal(result.status, "completed");
  }
  console.log("duplicate-create completed");
}

await main();
