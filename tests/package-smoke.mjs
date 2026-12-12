// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const repo = fileURLToPath(new URL("../", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "scintx-package-"));
const consumer = join(work, "consumer");
mkdirSync(consumer);
const npm = (args, cwd) =>
  execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd,
    encoding: "utf8",
  });
try {
  // Give prepack the installed compiler but no previously built dist tree.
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
    [{ filename }] = JSON.parse(
      npm(["pack", "--silent", "--json", "--pack-destination", work], source),
    );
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
  const example = `import { VERSION } from "@eclipse-scintx/sdk";
import assert from "node:assert/strict";
assert.equal(VERSION, "0.0.1");
`;
  writeFileSync(join(consumer, "consumer.mjs"), example);
  execFileSync(process.execPath, ["consumer.mjs"], {
    cwd: consumer,
    stdio: "inherit",
  });
  writeFileSync(
    join(consumer, "consumer.mts"),
    `import { VERSION } from "@eclipse-scintx/sdk";
const version: string = VERSION;
if (version !== "0.0.1") throw new Error("Unexpected SDK version");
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
} finally {
  rmSync(work, { recursive: true, force: true });
}
