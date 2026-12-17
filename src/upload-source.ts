// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { on } from "node:events";
import * as constants from "./constants.js";
import type { ArtifactInput } from "./artifact.js";
import { UploadSourceError } from "./errors.js";
import { nonempty } from "./wire-model.js";

const mediaTypePattern =
  /^[!#$%&'*+.^_`|~a-zA-Z0-9-]+\/[!#$%&'*+.^_`|~a-zA-Z0-9-]+(?:;[ -~]+)?$/;

/** Attribute only failures observed while reading this request's own source. */
function uploadFailures() {
  let failure: UploadSourceError | undefined;
  return {
    failed(cause: unknown) {
      failure = new UploadSourceError(cause);
      return failure;
    },
    sourceFailure(error: unknown) {
      // Fetch can wrap the reader's exception as its cause.
      if (error === failure || (error instanceof Error && error.cause === failure))
        return failure;
    },
  };
}

/** Read a caller-owned Node stream in paused mode. Detaching a request must not destroy its source. */
function nodeReader(source: Readable) {
  const events = on(source, "readable", { close: ["end", "close"] });
  async function* chunks() {
    if (!source.readableEnded && !source.destroyed) {
      try {
        while (!(await events.next()).done) {
          let chunk;
          while ((chunk = source.read()) !== null) yield chunk;
        }
      } finally {
        await events.return?.();
      }
    }
    if (source.errored) throw source.errored;
    if (!source.readableEnded) throw new Error("Upload stream closed before EOF");
  }
  const iterator = chunks();
  return {
    read: () => iterator.next(),
    releaseLock: () => {
      void events.return?.();
    },
  };
}

/** Fetch's native FormData accepts blobs. For a byte stream, frame the same single file part on demand. */
function streamFile(
  source: ReadableStream<Uint8Array> | Readable,
  filename: string,
  mediaType: string,
) {
  const boundary = "scintx-" + randomUUID();
  const escapedName = escapedFilename(filename);
  const encoder = new TextEncoder();
  const opening = encoder.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="content"; filename="${escapedName}"\r\nContent-Type: ${mediaType}\r\n\r\n`,
  );
  const closing = encoder.encode(`\r\n--${boundary}--\r\n`);
  const reader =
    source instanceof ReadableStream ? source.getReader() : nodeReader(source);
  let first = true;
  let released = false;
  const { failed, sourceFailure } = uploadFailures();
  async function readChunk() {
    try {
      const chunk = await reader.read();
      if (!chunk.done && !(chunk.value instanceof Uint8Array))
        throw new TypeError("Expected byte chunks from the upload source");
      return chunk;
    } catch (cause) {
      if (released) throw cause;
      throw failed(cause);
    }
  }
  async function closeUpload() {
    if (released) return;
    released = true;
    reader.releaseLock();
  }
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (first) {
          first = false;
          controller.enqueue(opening);
          return;
        }
        try {
          const chunk = await readChunk();
          if (released) return;
          if (chunk.done) {
            released = true;
            reader.releaseLock();
            controller.enqueue(closing);
            controller.close();
          } else {
            controller.enqueue(chunk.value);
          }
        } catch (error) {
          controller.error(error);
          await closeUpload();
        }
      },
      cancel: closeUpload,
    },
    { highWaterMark: 0 },
  );
  return {
    body,
    contentType: "multipart/form-data; boundary=" + boundary,
    closeUpload,
    sourceFailure,
  };
}

// Match FormData's quoting. The gateway counts the literal percent-encoded bytes.
function escapedFilename(filename: string) {
  return filename.replaceAll('"', "%22");
}

function checkMetadata(filename: string, mediaType: string) {
  if (
    !nonempty(filename) ||
    filename === "." ||
    filename === ".." ||
    /[\p{Cc}/\\]/u.test(filename) ||
    Buffer.byteLength(escapedFilename(filename)) > constants.MAX_FILENAME_BYTES ||
    !nonempty(mediaType) ||
    Buffer.byteLength(mediaType) > constants.MAX_MEDIA_TYPE_BYTES ||
    !mediaTypePattern.test(mediaType)
  )
    throw new TypeError("Invalid multipart filename or media type");
}

function uploadBlob(content: unknown, filename: string, mediaType: string) {
  const body = new FormData();
  if (content instanceof Uint8Array) {
    const blob = new Blob([new Uint8Array(content)], { type: mediaType });
    body.set("content", blob, filename);
    return { body };
  }
  if (!(content instanceof Blob))
    throw new TypeError("Expected bytes, a Blob, or a byte stream");
  // FormData reads file-backed blobs lazily. Fail the part before Fetch can
  // emit the closing boundary, without buffering the entire file.
  const { failed, sourceFailure } = uploadFailures();
  class UploadFile extends File {
    override stream() {
      const reader = super.stream().getReader();
      return new ReadableStream<Uint8Array<ArrayBuffer>>(
        {
          async pull(controller) {
            const chunk = await reader.read().catch((cause: unknown) => {
              throw failed(cause);
            });
            if (chunk.done) controller.close();
            else controller.enqueue(chunk.value);
          },
          cancel(reason) {
            return reader.cancel(reason);
          },
        },
        { highWaterMark: 0 },
      );
    }
  }
  body.set("content", new UploadFile([content], filename, { type: mediaType }));
  return { body, sourceFailure };
}

export function encodeContent(input: ArtifactInput) {
  const {
    content,
    filename = content instanceof File ? content.name : constants.DEFAULT_FILENAME,
    mediaType = (content instanceof Blob && content.type) ||
      constants.DEFAULT_MEDIA_TYPE,
  } = input;
  checkMetadata(filename, mediaType);
  if (content instanceof ReadableStream || content instanceof Readable)
    return streamFile(content, filename, mediaType);
  return uploadBlob(content, filename, mediaType);
}
