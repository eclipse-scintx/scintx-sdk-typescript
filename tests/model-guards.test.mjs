// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { test } from "node:test";

import { checkModels } from "../codegen/check-models.mjs";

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
