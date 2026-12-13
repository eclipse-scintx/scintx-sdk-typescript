// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { VERSION } from "../dist/index.js";

const pkg = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);

test("VERSION matches package.json", () => {
  assert.equal(VERSION, pkg.version);
});

test("Node types target the minimum supported Node major", () => {
  const minimum = /^>=(\d+)/.exec(pkg.engines.node);
  assert.ok(minimum, "Expected an explicit minimum Node version");
  const types = pkg.devDependencies["@types/node"];
  assert.match(types, /^\d+\.\d+\.\d+$/);
  assert.equal(types.split(".")[0], minimum[1]);
});
