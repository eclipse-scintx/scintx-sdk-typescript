# Eclipse SCINTX TypeScript SDK

Submit artifacts to the SCINTX gateway, read submission status and provider
results, and retrieve the gateway's policy report.

SDK version `0.0.1` requires Node.js 22 or later and an ES module import.
The standalone reference tests use the gateway's [`milestone-2` branch at `db4a774`](https://github.com/eclipse-scintx/scintx/tree/db4a774f411a93c08358ee10bc02ffe5f9503738),
which stores a policy verdict and its evidence for each terminal submission.
CI runs them in the `native-reference` job. The `official-compose` job runs the
packaged example against the gateway's Compose environment at
[`e3398d1`](https://github.com/eclipse-scintx/scintx/tree/e3398d1c2e1c63c383c04cc4ae1d3cf8ebcf0a3c).
Each registry maps the verdict, evidence status and rule IDs to its own
publication procedure.

See [SDK versioning and compatibility](VERSIONING.md) for upgrade guidance.

## Build and test

```sh
npm ci
npm test
npm run test:package
npm pack
```

Install the resulting archive with `npm install /path/to/eclipse-scintx-sdk-0.0.1.tgz`.
Import the SDK as `@eclipse-scintx/sdk`. Packing runs the TypeScript compiler.
The package test builds from a clean source copy and checks both JavaScript
and TypeScript consumers, including a project using only Node types.

## Evaluate a package

Set `SCINTX_BASE_URL` to your gateway URL. If the gateway requires authentication,
set `SCINTX_TOKEN` to its bearer token. The example submits a package URL, waits
for a terminal state and fetches the stored policy report.

Bearer tokens require HTTPS by default, including on loopback. For a
local test with a synthetic token and a trusted HTTP endpoint, the
example opts in only when `SCINTX_ALLOW_INSECURE_HTTP=true`. This sends
the token in cleartext. Keep the option disabled for real credentials.
For an unauthenticated gateway, unset `SCINTX_TOKEN`. An empty token is invalid.

Run this example after building the SDK with `node examples/assess.mjs`.

```js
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
```

For each report, the example prints every check with its status and number of
findings, then each finding with its severity.

Read the status and verdict separately. A completed scan can violate policy.
The reference providers accept package URLs. A digest or file upload can reach
a failed terminal state with unavailable evidence when no adapter supports it.

The gateway at the [integration baseline](VERSIONING.md) records a policy ID
and version at acceptance. A catalog change before a restart or an exhausted
attempt limit can lead to evaluation with different rules. Preserve the
returned report for auditing and keep policy definitions stable while jobs
are queued. The recorded reference alone cannot prove which rules ran.

A failed submission can contain error reports for providers that could
not evaluate the artifact. Inspect the processing reason, check outcomes,
evidence status and policy verdict separately. Run durations at this
baseline include queue and retry time. Upload filenames can occupy up to
255 UTF-8 bytes after escaping. Media types can occupy up to 128 bytes.

## Resume a submission

A creation receipt must contain `submission-` followed by 32 lowercase
hexadecimal digits. Treat an invalid receipt as an uncertain outcome and
reconcile it before submitting again.

To separate submission from polling, save the ID returned by
`(await client.submissions.create({ purl: "pkg:npm/left-pad@1.3.0" })).id`.
After a restart, use a configured client and the saved ID (`savedId`) to
read the existing job. The aggregate report records provider selection, runs
and normalized results. The policy report explains the verdict.

```js
const job = client.submissions.get(savedId);
const snapshot = await job.waitForCompletion();
const aggregate = await job.fetchAggregateReport();
const policy = await job.fetchPolicyReport();
console.log(snapshot.id, aggregate.providerReports.length, policy.policyVerdict);
```

Creation requires HTTP 202 and a valid submission body. The SDK takes the ID
from that body and uses it for all subsequent reads. The optional
`handle.location` exposes the raw `Location` header as metadata only.
The SDK never follows it or uses it to validate or recover an ID.
Once the receipt is validated, `create` returns the handle even if cancellation
or a timeout raced the final byte. Save its ID before starting a wait.

If creation raises `AmbiguousSubmissionError`, the gateway may have accepted
the artifact, but the SDK has no confirmed ID. This includes malformed
receipts and unexpected success statuses such as HTTP 201. Submitting the
same artifact again creates a separate job.

When the creation receipt already has a terminal status, the original
handle checks the stored policy report against the receipt's summary and
any embedded report. A conflict raises a protocol error. A handle rebuilt
from the ID alone has no receipt to compare.

The SDK uses the gateway's default policy. When fetching an aggregate report
before completion, expect HTTP 409. An unknown submission returns HTTP 404.
When the policy report is pending, `PolicyReportPendingError.retryAfterMs`
uses the gateway's HTTP date or delay in seconds, defaulting to one second.

The SDK never replays a submission. A confirmed DNS failure, connection
refusal or certificate rejection before transmission raises `TransportError`.
A confirmed connect timeout or a budget exhausted before transmission
raises `RequestTimeoutError`. Losing the connection, timing out or cancelling
after dispatch but before a usable receipt leaves acceptance uncertain,
as do HTTP 500, 502 and 504.
Check `AmbiguousSubmissionError.cause` and reconcile any missing receipt
before deciding whether to submit again.

An `ArtifactInput` is a `PurlArtifact`, `DigestArtifact` or `ContentArtifact`.
Use `artifacts.fromHex(text)` for a bare or prefixed SHA-256, SHA-384 or
SHA-512 digest, or `await artifacts.fromFile(path)` to upload a file.
The gateway returns an `Artifact` on the `Submission`. It can include
`ContentMetadata` or a `Digest` with a future algorithm. Provider counts
are available in `ProviderSummary`.

Import `evidence` and call `evidence(snapshot).checks()` to inspect each
`CheckReport` with its provider, run and capability. Each `AttributedCheck`
distinguishes `capabilityStatus` from the check's own `status`.
`evidence(snapshot).findings()` returns each evaluated finding as an
`AttributedFinding` with `check` and `finding` fields.
Validate saved documents with `parseSubmission(value)`,
`parseAggregateReport(value, submissionId)` or `parsePolicyReport(value, submissionId)`.

Parsers copy saved JSON, including nested extension fields. Editing the
original input cannot change a validated submission or report.

A failure reading the upload stream raises `UploadSourceError`.
Catch it separately from `GatewayError` and inspect `cause` for
the original failure. The SDK never replays the upload.

Fetch may expose only an abort when the request timer fires.
A confirmed connect timeout uses `RequestTimeoutError` for the request.
If the transport cannot tell whether a POST was sent, expect
`AmbiguousSubmissionError` even if the connection appeared to stall.
When both budgets expire, the earlier deadline applies, including time
spent preparing an upload. The assessment deadline wins an exact tie.

## Recover from a failed assessment

Handle `AmbiguousSubmissionError` first. The gateway may have
accepted the job, so never resubmit automatically. Catch `GatewayError`
for HTTP rejections, connection failures, protocol errors, unsupported states,
uncertain submissions, polling deadlines and pending policy reports.
Handle `RequestTimeoutError` and caller cancellation separately.

After `run` or `evaluate` accepts a receipt, a status read, policy read or
wait can still fail. Import `hasSubmission` and use `hasSubmission(error)`
in your catch block to access `error.submissionId` and `error.submission`,
the last validated snapshot. Save the ID and resume the existing job.
You can still catch `HttpStatusError` for HTTP status and problem details.
`evaluate` rejects a fetched policy that conflicts with the embedded report.
Errors from your own completion callback propagate unchanged.

If an assessment deadline expires before dispatch, `PollTimeoutError` has
no submission ID. A wait on a saved ID always retains `error.submissionId`,
even if the first read times out. Resume with `client.submissions.get(error.submissionId)`.
`hasSubmission(error)` is false until a validated snapshot is available.
If the deadline expires before completion, the SDK skips `onComplete`.
Check the last validated snapshot when available. It may already be terminal.
A shorter request budget raises `RequestTimeoutError`. Caller cancellation
raises an `AbortError` with the original abort reason in `cause`.

## Request limits

- `timeoutMs` defaults to 10,000 ms per request including GET retries.
  `uploadTimeoutMs` defaults to the same value and can extend the budget
  for multipart uploads. Supply a Blob, byte array or binary stream.
- `deadlineMs` defaults to 30,000 ms per wait or assessment and caps each
  request inside it. Polling begins at 150 ms and backs off to 2,000 ms.
  Raise both the upload timeout and the assessment deadline for long uploads.
- A read that exceeds its request budget raises `RequestTimeoutError`.
  Expiry of a wait for a known job raises `PollTimeoutError`.
  Pass an `AbortSignal` to cancel a wait. This stops the local operation
  while the gateway can continue processing.
- `maxRetries` defaults to two retries for GET transport failures and HTTP
  429, 502, 503 or 504. Redirects are refused. A custom `fetch` implementation
  must honor the request signal and manual redirect mode.
- Successful response bodies are limited to 16 MiB. Error documents exceeding
  8 KiB are discarded and the SDK keeps the HTTP status and a synthetic
  `http_error` title.

### Reader and recovery guarantees

Polling starts at 150 ms and backs off to a maximum of 2 seconds.
The default request timeout is 10 seconds, including up to two GET retries.
Uploads inherit that timeout. The default assessment deadline is 30 seconds.
A retry hint must be one to six decimal digits or a canonical GMT date
such as `Sun, 06 Nov 1994 08:49:37 GMT`. If the next delay cannot fit,
the original GET failure is returned. Creation is never retried.

A failed wait preserves the known submission ID even before the first read.
After a successful observation, the last validated snapshot is also available.
An error without a usable problem title receives `http_error` and the HTTP
status. Nonempty UTF-8 text up to 8 KiB is retained as `detail`. Treat it as
untrusted and potentially sensitive. Oversized diagnostics are discarded.

Responses must contain valid UTF-8 JSON and the required fields. Health
requires string values for `status`, `instanceId` and `version`. Readiness
requires the first two. Active submissions cannot carry terminal fields.
New fields and unfamiliar enum values are preserved. Individual checks
retain their reported findings. Only evaluated checks contribute to
aggregate findings and severity counts.

Edits to a returned snapshot cannot change subsequent SDK decisions.
TypeScript exposes mutable objects. Integer fields require JavaScript
safe integers. Larger values cannot be represented reliably.

## Verify the generated client

The generated client and models are included in the SDK. Only contributors
regenerating them need Node.js, Bash, JDK 17, and the
[OpenAPI Generator CLI 7.28.0 JAR](https://repo.maven.apache.org/maven2/org/openapitools/openapi-generator-cli/7.28.0/openapi-generator-cli-7.28.0.jar).

Export `OPENAPI_GENERATOR_JAR` with the path to the downloaded JAR.
This checkout includes an [offline copy](codegen/scintx.openapi.json) of the
[gateway OpenAPI document](https://github.com/eclipse-scintx/scintx/blob/d0db614dd5c40ddfadb150d195b8b35d024b30c2/openapi/scintx.openapi.json)
under EPL-2.0. The integration baseline predates that document. The Compose
revision `e3398d1` contains the same document.

```sh
bash scripts/generate.sh --spec codegen/scintx.openapi.json --check
bash tests/codegen/check-models.sh codegen/scintx.openapi.json .
```

The last command tests the model checker against the generated output.
The generator verifies [both checksums](codegen/inputs.sha256) and runs the
[configured generator](openapi-generator.json) with the SDK's
[templates](codegen/). Omit `--check` to update the generated sources.
Use `--output-dir DIR` to write or check a separate tree. Edit the templates
or contract to change generated code.

The generator checks the JSON-form OpenAPI document against the emitted component
guards before installing them. Review unsupported property shapes and omitted
fields when changing the input pin. The guards validate known fields and keep
extra response fields and unfamiliar enum strings for forward compatibility.

## Reference integration

Run `bash tests/reference/run-integration.sh` to build the pinned gateway with
Go and exercise the packaged SDK against recorded provider responses. The
script requires Git, Python and the SDK build tools.

[Eclipse contribution guide](CONTRIBUTING.md) | [EPL-2.0 license](LICENSE)
