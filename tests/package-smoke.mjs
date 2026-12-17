// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  cpSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const repo = fileURLToPath(new URL("../", import.meta.url));
const { version } = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
const work = mkdtempSync(join(tmpdir(), "scintx-package-"));
const consumer = join(work, "consumer");
mkdirSync(consumer);
const npm = (args, cwd) =>
  execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd,
    encoding: "utf8",
  });
try {
  // A developer may have built an earlier revision that included a removed module.
  const source = mkdtempSync(join(repo, ".package-source-"));
  let filename;
  try {
    for (const input of [
      "src",
      "tsconfig.json",
      "package.json",
      "README.md",
      "LICENSE",
      "NOTICE.md",
    ])
      cpSync(join(repo, input), join(source, input), { recursive: true });
    mkdirSync(join(source, "dist"));
    writeFileSync(join(source, "dist", "removed.js"), "export {};");
    const [archive] = JSON.parse(
      npm(["pack", "--silent", "--json", "--pack-destination", work], source),
    );
    assert.ok(!archive.files.some((file) => file.path === "dist/removed.js"));
    filename = archive.filename;
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
  writeFileSync(
    join(consumer, "package.json"),
    JSON.stringify({ private: true, type: "module" }),
  );
  npm(
    [
      "install",
      "--offline",
      "--no-audit",
      "--no-fund",
      "--ignore-scripts",
      join(work, filename),
    ],
    consumer,
  );
  const example = `import {ScintxClient, GatewayError, HttpStatusError, RequestTimeoutError, VERSION} from "@eclipse-scintx/sdk";
import assert from "node:assert/strict";
const snapshot = {id:"submission-0123456789abcdef0123456789abcdef", schemaVersion:"1", status:"completed",
  reason:"all_providers_completed", completedAt:"2026-01-01T00:01:00Z",
  artifact:{purl:"pkg:npm/demo@1"}, acceptedAt:"2026-01-01T00:00:00Z"};
const client = new ScintxClient({baseUrl:"http://gateway", fetch:async () => Response.json(snapshot)});
const seen = await client.submissions.get(snapshot.id).fetch({onComplete: async s => {assert.equal(s.id,snapshot.id);}});
assert.equal(VERSION,process.argv[2]);
assert.deepEqual(seen,snapshot);
const missing = new ScintxClient({baseUrl:"http://gateway", fetch:async () => new Response(null,{status:404})});
await assert.rejects(missing.submissions.get(snapshot.id).fetch(), error =>
  error instanceof GatewayError && error instanceof HttpStatusError && error.name === "HttpStatusError");
assert.equal(new RequestTimeoutError() instanceof GatewayError, false);
`;
  writeFileSync(join(consumer, "consumer.mjs"), example);
  execFileSync(process.execPath, ["consumer.mjs", version], {
    cwd: consumer,
    stdio: "inherit",
  });
  writeFileSync(
    join(consumer, "consumer.mts"),
    `import {
  ScintxClient, GatewayError, HttpStatusError, ProtocolError, TransportError, RequestTimeoutError, PollTimeoutError,
  artifacts, hasSubmission, evidence, parseAggregateReport, type AggregateReport,
  type ArtifactInput, type Artifact, type Digest, type ContentMetadata,
  type PurlArtifact, type ContentArtifact, type DigestArtifact,
  type Submission, type ProviderSummary, type CheckReport,
  type AttributedCheck, type AttributedFinding,
} from "@eclipse-scintx/sdk";
const input: ArtifactInput = {purl:"pkg:npm/demo@1"};
const gatewayFailure: GatewayError = new ProtocolError("Invalid response");
if (!(gatewayFailure instanceof GatewayError)) throw Error("Missing gateway error base");
const purlInput: PurlArtifact = input;
const digestInput: DigestArtifact = artifacts.fromHex("ab".repeat(32));
const fileInput: (path: string) => Promise<ContentArtifact> = artifacts.fromFile;
if (digestInput.digest.algorithm !== "sha256") throw Error("Wrong digest algorithm");
const client = new ScintxClient({baseUrl:"http://gateway", fetch:async () => Response.json({
  schemaVersion:"1", id:"submission-0123456789abcdef0123456789abcdef", status:"completed",
  reason:"all_providers_completed", completedAt:"2026-01-01T00:01:00Z",
  acceptedAt:"2026-01-01T00:00:00Z", artifact:input
},{status:202})});
const terminal: Submission = await client.assessments.run(input, {onComplete: async s => { if (!s.id) throw Error("Missing id"); }});
function recover(error: PollTimeoutError): string | undefined {
  const id: string | undefined = error.submissionId;
  const beforeRead: Pick<PollTimeoutError,"submissionId" | "submission"> = id === undefined ? {} : {submissionId:id};
  if (hasSubmission(error)) {
    const observedId: string = error.submissionId;
    const last: Submission = error.submission;
    if (observedId !== last.id) throw Error("Snapshot ID mismatch");
    return last.id;
  }
  return beforeRead.submissionId;
}
if (recover(new PollTimeoutError(terminal.id)) !== terminal.id) throw Error("Missing saved ID");
if (recover(new PollTimeoutError(undefined)) !== undefined) throw Error("Invented submission ID");
const details: (string | undefined)[] = [
  terminal.reason, terminal.policy?.id, terminal.policyVerdict, terminal.evidenceStatus
];
const done: number | undefined = terminal.providerSummary?.completed;
const providerIds: string[] = terminal.reports?.map(report => report.id) ?? [];
const summary: ProviderSummary | undefined = terminal.providerSummary;
const artifact: Artifact = terminal.artifact;
const metadata: ContentMetadata | undefined = artifact.contentMeta;
const digest: Digest<string> | undefined = artifact.digest;
const detailsByCheck: AttributedCheck[] = evidence(terminal).checks();
for (const row of detailsByCheck) {
  const report: CheckReport = {status:row.status, findings:row.findings};
  const status: string = row.capabilityStatus;
}
for (const pair of evidence(terminal).findings()) {
  const result: AttributedFinding = pair;
  const source: AttributedCheck = result.check;
  const id: string = result.finding.id;
}
const readAggregate: (value: unknown, id: string) => AggregateReport = parseAggregateReport;
function recoveryContext(error: HttpStatusError | ProtocolError | TransportError | RequestTimeoutError) {
  const id: string | undefined = error.submissionId;
  const snapshot: Submission | undefined = error.submission;
  return {id,snapshot};
}
if (providerIds.length) throw Error("Unexpected provider reports");
if (details.length !== 4 || done !== undefined) throw Error("Unexpected details");
if (terminal.status !== "completed" || typeof client.submissions.get(terminal.id).fetchPolicyReport !== "function") throw Error("Unexpected API");
`,
  );
  for (const libs of [
    ["--lib", "ES2022,DOM,DOM.Iterable"],
    [
      "--lib",
      "ES2022",
      "--typeRoots",
      join(repo, "node_modules/@types"),
      "--types",
      "node",
    ],
  ]) {
    execFileSync(
      process.execPath,
      [
        join(repo, "node_modules/typescript/bin/tsc"),
        "--strict",
        "--module",
        "NodeNext",
        "--target",
        "ES2022",
        ...libs,
        "--outDir",
        "out",
        "consumer.mts",
      ],
      { cwd: consumer, stdio: "inherit" },
    );
    execFileSync(process.execPath, ["out/consumer.mjs"], {
      cwd: consumer,
      stdio: "inherit",
    });
  }
  console.log("Packed JS and compiled TypeScript consumers passed", filename);
  if (process.argv.includes("--integration")) {
    // Running beside the consumer resolves the installed tarball.
    for (const input of ["integration.mjs", "fixtures"])
      cpSync(join(repo, "tests", input), join(consumer, input), { recursive: true });
    execFileSync(process.execPath, ["integration.mjs"], {
      cwd: consumer,
      stdio: "inherit",
    });
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
