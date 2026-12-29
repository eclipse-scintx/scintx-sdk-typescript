// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0

import { ScintxClient } from "@eclipse-scintx/sdk";

const client = new ScintxClient({
  baseUrl: process.env.SCINTX_BASE_URL,
  token: process.env.SCINTX_TOKEN,
  allowInsecureHttp: process.env.SCINTX_ALLOW_INSECURE_HTTP === "true",
});
const result = await client.assessments.evaluate({ purl: "pkg:npm/lodash@4.17.20" });
console.log(result.submission.id, result.submission.status);
for (const report of result.submission.reports ?? []) {
  for (const [capability, { checks }] of Object.entries(report.capabilities).sort()) {
    for (const [check, { status, findings }] of Object.entries(checks).sort()) {
      console.log(report.provider, `${capability}/${check}`, status, findings.length);
      for (const finding of findings) console.log(`  ${finding.id}`, finding.severity);
    }
  }
}
console.log(result.verdict, result.policyReport.evidenceStatus);
