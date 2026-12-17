// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { checkDocument, checkModels } from "../../codegen/check-models.mjs";

function guard(name, ...fields) {
  const body = fields.map((field) => "  " + field + ",").join("\n");
  return `export const is${name} = model(() => ({\n${body}\n}));`;
}

function model(properties) {
  return { type: "object", properties, required: Object.keys(properties) };
}

function endpoint(operationId, schema) {
  const content = { "application/json": { schema } };
  return { get: { operationId, responses: { 200: { content } } } };
}

function probeDocument() {
  const status = { type: "string" };
  return {
    components: { schemas: {} },
    paths: {
      "/healthz": endpoint("health", model({ status, version: { type: "string" } })),
      "/readyz": endpoint("ready", model({ status })),
    },
  };
}

const health = guard("HealthProbe", "status: text", "version: text");
const ready = guard("ReadyProbe", "status: text");

const spec =
  process.env.SCINTX_SPEC ??
  new URL("../../codegen/scintx.openapi.yaml", import.meta.url);
const generated =
  process.env.SCINTX_MODELS ??
  new URL("../../src/generated-models.ts", import.meta.url);
const retryable = "  retryable: bool,";
const submission = "export const isSubmission = model(() => ({";

// A source checkout may generate preview files outside the package tree.
if (
  "SCINTX_MODELS" in process.env ||
  existsSync(new URL("../../src/scintx-client.ts", import.meta.url))
) {
  const source = readFileSync(generated, "utf8").replaceAll("\r\n", "\n");
  const document = JSON.parse(readFileSync(spec, "utf8"));
  test("generated model fields", () => {
    checkDocument(document, source);
    for (const [id, original, replacement, expected] of [
      [
        "required-as-optional",
        retryable,
        "  retryable: optional(bool),",
        /Unexpected generated guard for AdapterError\.retryable/,
      ],
      [
        "optional-as-required",
        "  reason: optional(text),",
        "  reason: text,",
        /Unexpected generated guard for .*\.reason/,
      ],
      [
        "missing-field",
        retryable + "\n",
        "",
        /Missing generated field AdapterError\.retryable/,
      ],
      [
        "extra-field",
        retryable,
        retryable + "\n  extra: text,",
        /field count for AdapterError/,
      ],
      [
        "duplicate-field",
        retryable,
        retryable + "\n" + retryable,
        /Duplicate generated field AdapterError\.retryable/,
      ],
      [
        "duplicate-model",
        submission,
        submission + "\n  id: text,\n}));\n" + submission,
        /Duplicate generated model Submission/,
      ],
    ]) {
      assert.ok(source.includes(original), id);
      assert.throws(
        () => checkDocument(document, source.replace(original, replacement)),
        expected,
        id,
      );
    }
  });

  test("generation rejects missing models, skipped fields and unsupported shapes", () => {
    checkDocument(document, source);
    const health =
      document.paths["/healthz"].get.responses["200"].content["application/json"]
        .schema;
    const probe = (status) => ({
      ...health,
      properties: { ...health.properties, status },
    });
    checkModels({ HealthProbe: health }, source);
    assert.throws(() => checkModels({ Unmapped: health }, source), /Unmapped/);
    const statusOnly = {
      type: "object",
      required: ["status"],
      properties: { status: health.properties.status },
    };
    assert.throws(
      () => checkModels({ HealthProbe: statusOnly }, source),
      /field count for HealthProbe/,
    );
    assert.throws(
      () => checkModels({ HealthProbe: probe({ type: "number" }) }, source),
      /HealthProbe.status/,
    );
    assert.throws(
      () =>
        checkModels(
          {
            HealthProbe: {
              ...health,
              properties: { ...health.properties, missing: { type: "string" } },
            },
          },
          source,
        ),
      /HealthProbe.missing/,
    );
    assert.throws(
      () => checkModels({ HealthProbe: probe({ type: "integer" }) }, source),
      /HealthProbe.status/,
    );
  });
}

test("generated models must contain each declared field exactly once", () => {
  const schemas = { Item: model({ id: { type: "string" } }) };
  const check = (...fields) => checkModels(schemas, guard("Item", ...fields));
  check("id: text");
  assert.throws(() => check("id: text", "extra: bool"), /field count for Item/);
  assert.throws(
    () => check("id: bool", "id: text"),
    /Duplicate generated field Item\.id/,
  );
  assert.throws(() => check("other: text"), /Missing generated field Item\.id/);
});

test("typed and untyped schema versions require the literal version guard", () => {
  for (const [name, schemaVersion] of Object.entries({
    Submission: { const: "1" },
    ProviderReport: { const: "1" },
    AggregateReport: { type: "string", const: "1" },
    PolicyReport: { type: "string", const: "1" },
  })) {
    const schemas = { [name]: model({ schemaVersion }) };
    const source = guard(name, "schemaVersion: constants.schemaVersion");
    checkModels(schemas, source);
    assert.throws(
      () => checkModels(schemas, guard(name, "schemaVersion: text")),
      /Unexpected generated guard for .*\.schemaVersion/,
    );
    schemaVersion.const = "2";
    assert.throws(() => checkModels(schemas, source), /Unsupported constant/);
  }
});

for (const [path, operationId] of Object.entries({
  "/healthz": "health",
  "/readyz": "ready",
})) {
  test(`probe-${operationId} requires its GET route and operation ID`, () => {
    const document = probeDocument();
    const check = () => checkDocument(document, health + ready);
    const operation = document.paths[path].get;
    const expected = { message: `Expected operationId ${operationId} for GET ${path}` };
    check();
    delete operation.operationId;
    assert.throws(check, expected);
    operation.operationId = "renamed";
    assert.throws(check, expected);
    delete document.paths[path];
    assert.throws(check, { message: `Missing JSON response schema for GET ${path}` });
  });
}

test("probe guards match their inline GET 200 response schemas", () => {
  const document = probeDocument();
  const check = (source) => checkDocument(document, source);
  check(health + ready);
  assert.throws(() => check(ready), /Missing or unsupported model HealthProbe/);
  assert.throws(() => check(health), /Missing or unsupported model ReadyProbe/);
  assert.throws(
    () => check(health.replace("version: text", "version: bool") + ready),
    /HealthProbe\.version/,
  );
  assert.throws(
    () => check(health + ready.replace("text", "optional(text)")),
    /ReadyProbe\.status/,
  );
  delete document.paths["/readyz"].get.responses[200];
  assert.throws(() => check(health + ready), /GET \/readyz/);
});
