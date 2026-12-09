// Copyright (c) 2026 Contributors to the Eclipse Foundation
//
// SPDX-License-Identifier: EPL-2.0
import { VERSION } from "@eclipse-scintx/sdk";
import { argv } from "node:process";

const expected = argv[2];
const version: string = VERSION;
if (version !== expected) {
  throw new Error(`expected ${expected}, got ${version}`);
}
console.log(version);
