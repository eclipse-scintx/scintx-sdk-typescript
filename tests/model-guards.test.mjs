// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { test } from "node:test";

import { checkDocument, checkModels } from "../codegen/check-models.mjs";

function guard(name, ...fields) {
  const body = fields.map((field) => "  " + field + ",").join("\n");
  return `export const is${name} = model(() => ({\n${body}\n}));`;
}

function model(properties) {
  return { type: "object", properties, required: Object.keys(properties) };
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

test("typed and untyped schema versions require the literal version guard", () => {
  for (const [name, schemaVersion] of Object.entries({
    Submission: { const: "1" },
    ProviderReport: { const: "1" },
    PolicyReport: { type: "string", const: "1" },
    AggregateReport: { type: "string", const: "1" },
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
