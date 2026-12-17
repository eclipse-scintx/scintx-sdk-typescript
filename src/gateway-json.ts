// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import * as constants from "./constants.js";
import { ProtocolError, HttpStatusError } from "./errors.js";
import { responseText } from "./limited-body.js";

export interface Operation<M extends string> {
  method: M;
  path: string;
  status: number;
}

// JSON.parse rejects NaN and Infinity tokens, but a valid exponent can still
// overflow to Infinity, including in an otherwise untyped extension field.
function parseJson(text: string) {
  return JSON.parse(text, (_key, value: unknown) => {
    if (typeof value === "number" && !Number.isFinite(value))
      throw new SyntaxError("JSON number exceeds the supported range");
    return value;
  });
}

async function httpError(
  response: Response,
  method: string,
  path: string,
): Promise<HttpStatusError> {
  const diagnostic = await responseText(response);
  let problem: Record<string, unknown> = {
    title: constants.DEFAULT_PROBLEM_TITLE,
    status: response.status,
    ...(diagnostic ? { detail: diagnostic } : {}),
  };
  try {
    const body = parseJson(diagnostic);
    if (body && typeof body.title === "string") problem = body;
  } catch {
    /* Preserve bounded plain-text diagnostics. */
  }
  return new HttpStatusError(
    response.status,
    problem,
    method,
    path,
    response.headers.get("retry-after"),
  );
}

export async function responseJson(
  response: Response,
  { method, path, status }: Operation<"POST" | "GET">,
): Promise<unknown> {
  if (!response.ok) throw await httpError(response, method, path);
  if (response.status !== status) {
    await response.body?.cancel();
    const target = method === "POST" ? "submission" : "GET " + path;
    throw new ProtocolError("Expected HTTP " + status + " for " + target);
  }
  const text = await responseText(response);
  try {
    return parseJson(text);
  } catch (error) {
    const message =
      method === "POST"
        ? "Invalid JSON submission receipt"
        : "Invalid JSON response for GET " + path;
    throw new ProtocolError(message, { cause: error });
  }
}

export function retryAfterDelay(value: string | null): number | undefined {
  if (
    value &&
    value.length <= constants.MAX_RETRY_AFTER_DIGITS &&
    /^[0-9]+$/.test(value)
  )
    return Number(value) * 1000;
  if (
    value &&
    /^[A-Za-z]{3}, [0-9]{2} [A-Za-z]{3} [0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2} GMT$/.test(
      value,
    )
  ) {
    const date = Date.parse(value);
    if (Number.isFinite(date) && new Date(date).toUTCString() === value)
      return Math.max(0, date - Date.now());
  }
  return undefined;
}
