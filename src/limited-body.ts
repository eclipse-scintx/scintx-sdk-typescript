// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import * as constants from "./constants.js";
import { ProtocolError } from "./errors.js";

/** Count decoded response bytes even when the gateway omits Content-Length. */
export async function responseText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  function decode(chunk?: Uint8Array) {
    try {
      return decoder.decode(chunk, { stream: chunk !== undefined });
    } catch (cause) {
      throw new ProtocolError("Invalid UTF-8 gateway response", { cause });
    }
  }
  let remaining = response.ok
    ? constants.MAX_RESPONSE_BYTES
    : constants.MAX_PROBLEM_BYTES;
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text + decode();
      if (value.byteLength > remaining) {
        await reader.cancel().catch(() => {});
        // Preserve HTTP status, but never interpret a truncated error document.
        if (!response.ok) return "";
        const limitMiB = constants.MAX_RESPONSE_BYTES / (1024 * 1024);
        throw new ProtocolError("Gateway response exceeds " + limitMiB + " MiB");
      }
      remaining -= value.byteLength;
      text += decode(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (!response.ok && error instanceof ProtocolError) return "";
    throw error;
  } finally {
    reader.releaseLock();
  }
}
