// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import {
  AmbiguousSubmissionError,
  GatewayError,
  ScintxClient,
  UploadSourceError,
  artifacts,
} from "@eclipse-scintx/sdk";
import { root, fixture, behavior, behaviorClient } from "./client-test-support.mjs";

test("shared behavior: filename-escape-limit", async () => {
  const { client, calls } = behaviorClient(async (_terminal, init) => {
    const body = await new Response(init.body, { headers: init.headers }).text();
    assert.ok(body.includes('filename="' + "a".repeat(248) + '%22.bin"'));
    return Response.json(fixture(behavior["polling-resume"].receipt), { status: 202 });
  });
  const bytes = new Uint8Array([1]);
  for (const content of [bytes, Readable.from([bytes])]) {
    await assert.rejects(
      client.submissions.create({ content, filename: "a".repeat(250) + '".bin' }),
      TypeError,
    );
  }
  assert.deepEqual(calls, []);
  for (const content of [bytes, Readable.from([bytes])])
    await client.submissions.create({ content, filename: "a".repeat(248) + '".bin' });
  assert.deepEqual(calls, ["POST /v1/submissions", "POST /v1/submissions"]);
});

test("shared behavior: upload-metadata", async () => {
  const content = new Uint8Array([1]);
  const filename = "é".repeat(127) + "a";
  const mediaType = "text/" + "a".repeat(123);
  const parts = [];
  const { client, calls } = behaviorClient((_terminal, init) => {
    const file = init.body.get("content");
    parts.push([file.name, file.type]);
    return Response.json(fixture(behavior["polling-resume"].receipt), { status: 202 });
  });
  for (const invalid of [
    ".",
    "..",
    "dir/file",
    "dir\\file",
    "bad\tname",
    "bad\x7fname",
    "é".repeat(128),
  ]) {
    await assert.rejects(
      client.submissions.create({ content, filename: invalid }),
      TypeError,
    );
  }
  for (const invalid of ["text", "text/", "text/plain\r\n", mediaType + "a"]) {
    await assert.rejects(
      client.submissions.create({ content, mediaType: invalid }),
      TypeError,
    );
  }
  assert.deepEqual(calls, []);
  await client.submissions.create({ content, filename, mediaType });
  await client.submissions.create({ content });
  assert.deepEqual(parts, [
    [filename, mediaType],
    ["artifact.bin", "application/octet-stream"],
  ]);
  assert.deepEqual(calls, ["POST /v1/submissions", "POST /v1/submissions"]);
});

test("shared behavior: upload-source-failure", async (t) => {
  const partial = new TextEncoder().encode("partial");
  for (const sourceFailed of [true, false]) {
    const reason = new Error(
      sourceFailed ? "local upload source failed" : "lost connection",
    );
    let failSource;
    const content = new ReadableStream({
      start(controller) {
        controller.enqueue(partial);
        failSource = () => controller.error(reason);
      },
    });
    const { client, calls } = behaviorClient(async (_terminal, { body }) => {
      const reader = body.getReader();
      try {
        await reader.read(); // Multipart header.
        assert.deepEqual((await reader.read()).value, partial);
        if (!sourceFailed) throw reason;
        failSource();
        await reader.read();
      } finally {
        reader.releaseLock();
      }
    });
    await assert.rejects(client.submissions.create({ content }), (error) => {
      assert.ok(
        error instanceof (sourceFailed ? UploadSourceError : AmbiguousSubmissionError),
      );
      assert.equal(
        error.name,
        sourceFailed ? "UploadSourceError" : "AmbiguousSubmissionError",
      );
      assert.equal(error instanceof GatewayError, !sourceFailed);
      assert.equal(error.cause, reason);
      return true;
    });
    assert.deepEqual(calls, ["POST /v1/submissions"]);
    assert.equal(content.locked, false);
  }

  // openAsBlob reads lazily. A changed file can fail after the multipart header.
  const path = resolve(tmpdir(), "scintx-" + randomUUID());
  await writeFile(path, "original", { flag: "wx" });
  t.after(() => unlink(path));
  const file = await artifacts.fromFile(path);
  await writeFile(path, "changed after opening");
  const chunks = [];
  let sourceError;
  const { client, calls } = behaviorClient(async (_terminal, { body }) => {
    assert.ok(body instanceof FormData);
    const reader = new Response(body).body.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
    } catch (cause) {
      sourceError = cause;
      throw new TypeError("fetch failed", { cause });
    } finally {
      reader.releaseLock();
    }
    assert.fail("A failed file read must not complete the multipart body");
  });
  await assert.rejects(client.submissions.create(file), (error) => {
    assert.ok(error instanceof UploadSourceError, error.name);
    assert.equal(error, sourceError);
    assert.equal(error.cause.name, "NotReadableError");
    assert.equal(error instanceof GatewayError, false);
    return true;
  });
  assert.deepEqual(calls, ["POST /v1/submissions"]);
  assert.equal(chunks.length, 1);
  assert.match(new TextDecoder().decode(chunks[0]), /Content-Disposition: form-data/i);
});

test("M2 receipts expose location, file-backed blobs and explicit duplicate creates", async () => {
  const receipt = fixture(behavior["polling-resume"].receipt);
  let n = 0;
  const client = new ScintxClient({
    baseUrl: "http://gateway",
    fetch: async (_url, init) => {
      assert.equal(init.headers.Authorization, undefined);
      assert.equal(init.redirect, "manual");
      const part = init.body.get("content");
      assert.equal(part.name, "sdk-behavior.json");
      assert.deepEqual(JSON.parse(await part.text()), behavior);
      const id = "submission-" + (++n).toString(16).padStart(32, "0");
      return Response.json(
        { ...receipt, id },
        { status: 202, headers: { Location: "/v1/submissions/" + id } },
      );
    },
  });
  const file = await artifacts.fromFile(
    resolve(root, "sdk-behavior.json"),
    "application/json",
  );
  const one = await client.submissions.create(file);
  const two = await client.submissions.create(file);
  assert.equal(one.location, "/v1/submissions/" + one.id);
  assert.equal(one.acceptedSnapshot.id, one.id);
  assert.notEqual(one.id, two.id);
});

test("file-backed and in-memory blobs arrive intact over HTTP", async (t) => {
  // An injected fetch can read the Blob directly. Only a real request drains the
  // multipart stream, so check what the server received.
  const receipt = fixture(behavior["polling-resume"].receipt);
  const received = [];
  const server = createServer(async (request, response) => {
    const body = await buffer(request);
    const form = await new Response(body, { headers: request.headers }).formData();
    const part = form.get("content");
    received.push({
      request: request.method + " " + request.url,
      fields: [...form.keys()],
      filename: part.name,
      mediaType: part.type,
      bytes: Buffer.from(await part.arrayBuffer()),
    });
    response.writeHead(202, { "Content-Type": "application/json" });
    response.end(JSON.stringify(receipt));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const client = new ScintxClient({
    baseUrl: "http://127.0.0.1:" + server.address().port,
    timeoutMs: 5000,
  });

  // Span several read chunks and include bytes that are not valid UTF-8.
  const bytes = Buffer.from(Uint8Array.from({ length: 200_000 }, (_, i) => i % 251));
  const name = "scintx-" + randomUUID() + ".tgz";
  const path = resolve(tmpdir(), name);
  await writeFile(path, bytes, { flag: "wx" });
  t.after(() => unlink(path));
  const mediaType = "application/gzip";
  for (const [input, filename] of [
    [await artifacts.fromFile(path, mediaType), name],
    [{ content: new Blob([bytes], { type: mediaType }), filename: "m.tgz" }, "m.tgz"],
  ]) {
    const handle = await client.submissions.create(input);
    assert.equal(handle.id, receipt.id);
    assert.deepEqual(handle.acceptedSnapshot, receipt);
    const { bytes: sent, ...part } = received.pop();
    assert.deepEqual(part, {
      request: "POST /v1/submissions",
      fields: ["content"],
      filename,
      mediaType,
    });
    assert.ok(sent.equals(bytes), "Received bytes differ from the source");
    assert.deepEqual(received, []);
  }
});

test("an upload source connection failure after a partial write preserves its cause", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  for (const code of ["ENOTFOUND", "ECONNREFUSED"]) {
    const reason = Object.assign(new Error("Upload source failed"), { code });
    let fail;
    let content;
    if (code === "ENOTFOUND") {
      content = new ReadableStream({
        start(controller) {
          controller.enqueue(bytes);
          fail = () => controller.error(reason);
        },
      });
    } else {
      content = new Readable({ read() {} });
      content.push(bytes);
      fail = () => content.destroy(reason);
    }
    const { client, calls } = behaviorClient(async (_terminal, { body }) => {
      const reader = body.getReader();
      try {
        await reader.read(); // Multipart header.
        assert.deepEqual([...(await reader.read()).value], [...bytes]);
        fail();
        await reader.read();
      } catch (cause) {
        throw new TypeError("fetch failed", { cause });
      } finally {
        reader.releaseLock();
      }
    });
    await assert.rejects(client.submissions.create({ content }), (error) => {
      assert.ok(error instanceof UploadSourceError);
      assert.equal(error.cause, reason);
      return true;
    });
    assert.deepEqual(calls, ["POST /v1/submissions"]);
    if (content instanceof ReadableStream) assert.equal(content.locked, false);
    else assert.equal(content.listenerCount("readable"), 0);
  }
});

test("a transport error cannot impersonate a failed upload source", async () => {
  const cause = new UploadSourceError(new Error("external failure"));
  const { client, calls } = behaviorClient(() => {
    throw cause;
  });
  const content = new ReadableStream();
  await assert.rejects(client.submissions.create({ content }), (error) => {
    assert.ok(error instanceof AmbiguousSubmissionError);
    assert.equal(error.cause, cause);
    return true;
  });
  assert.equal(content.locked, false);
  assert.deepEqual(calls, ["POST /v1/submissions"]);
});

test("M2 streams multipart bytes with backpressure and releases caller-owned input on an early failure", async () => {
  let pulls = 0;
  const data = [new Uint8Array([0]), new Uint8Array([255, 10])];
  const source = new ReadableStream(
    {
      pull(controller) {
        const chunk = data[pulls++];
        if (chunk) controller.enqueue(chunk);
        else controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  const client = new ScintxClient({
    baseUrl: "http://gateway",
    fetch: async (_url, init) => {
      assert.equal(pulls, 0);
      assert.equal(init.duplex, "half");
      const multipart = await new Response(init.body, {
        headers: init.headers,
      }).formData();
      const file = multipart.get("content");
      assert.equal(file.name, "demo.bin");
      assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [0, 255, 10]);
      return Response.json(fixture(behavior["polling-resume"].receipt), {
        status: 202,
      });
    },
  });
  await client.submissions.create({ content: source, filename: "demo.bin" });
  assert.equal(source.locked, false);
  let cancelled = false;
  const interrupted = new ReadableStream(
    {
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  const offline = new ScintxClient({
    baseUrl: "http://gateway",
    fetch: async () => {
      throw Error("connection lost");
    },
  });
  await assert.rejects(
    offline.submissions.create({ content: interrupted }),
    AmbiguousSubmissionError,
  );
  assert.equal(cancelled, false);
  assert.equal(interrupted.locked, false);
  await interrupted.cancel();
  assert.equal(cancelled, true);
  const nodeSource = Readable.from([Buffer.from("still readable")]);
  await assert.rejects(
    offline.submissions.create({ content: nodeSource }),
    AmbiguousSubmissionError,
  );
  assert.equal(nodeSource.destroyed, false);
  assert.equal(nodeSource.listenerCount("readable"), 0);
  const remaining = [];
  for await (const chunk of nodeSource) remaining.push(chunk);
  assert.equal(Buffer.concat(remaining).toString(), "still readable");
});
