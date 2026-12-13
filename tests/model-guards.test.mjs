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

function endpoint(schema) {
  const content = { "application/json": { schema } };
  return { get: { responses: { 200: { content } } } };
}

test("probe guards match their inline GET 200 response schemas", () => {
  const status = { type: "string" };
  const document = {
    components: { schemas: {} },
    paths: {
      "/healthz": endpoint(model({ status, version: { type: "string" } })),
      "/readyz": endpoint(model({ status })),
    },
  };
  const health = guard("HealthProbe", "status: text", "version: text");
  const ready = guard("ReadyProbe", "status: text");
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
