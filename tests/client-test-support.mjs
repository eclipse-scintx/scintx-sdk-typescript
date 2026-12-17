// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import { setTimeout as sleep } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { ScintxClient } from "@eclipse-scintx/sdk";

export const root =
  process.env.SCINTX_CONFORMANCE_DIR ??
  fileURLToPath(new URL("./fixtures/m2/", import.meta.url));
export const fixture = (name) => JSON.parse(readFileSync(resolve(root, name), "utf8"));
export const behavior = fixture("sdk-behavior.json");

export function behaviorClient(respond) {
  const terminal = fixture(behavior.terminal);
  const calls = [];
  const client = new ScintxClient({
    baseUrl: "http://gateway",
    maxRetries: 0,
    fetch: async (url, init) => {
      calls.push(init.method + " " + new URL(url).pathname);
      return respond(terminal, init);
    },
  });
  return { client, calls, id: terminal.id };
}

export function replyClient(...responses) {
  const calls = [];
  const sdk = new ScintxClient({
    baseUrl: "http://gateway",
    maxRetries: 0,
    fetch: async (url, init) => {
      calls.push(init.method + " " + new URL(url).pathname);
      const next = responses.shift();
      return typeof next === "function" ? next() : Response.json(next);
    },
  });
  return { sdk, calls };
}

export function unusableReceipts() {
  const receipt = fixture(behavior["polling-resume"].receipt);
  const location = "/v1/submissions/" + receipt.id;
  return [
    [202, "{", location],
    [202, JSON.stringify({ ...receipt, id: "" }), location],
    [202, JSON.stringify({ ...receipt, schemaVersion: "2" }), location],
    [201, JSON.stringify(receipt), location],
    [201, JSON.stringify(receipt), behavior["submission-location-conflict"].location],
  ];
}

export function requestBudgetClient() {
  const accepted = fixture(behavior["polling-resume"].receipt);
  return new ScintxClient({
    baseUrl: "https://gateway.example",
    timeoutMs: 50,
    uploadTimeoutMs: 2000,
    maxRetries: 0,
    fetch: async (_url, init) => {
      if (init.method === "POST" && !(init.body instanceof FormData))
        return Response.json(accepted, { status: 202 });
      await sleep(init.method === "POST" ? 200 : 1000, undefined, {
        signal: init.signal,
      });
      return Response.json(accepted, { status: 202 });
    },
  });
}
