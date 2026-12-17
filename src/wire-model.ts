// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import { ProtocolError } from "./errors.js";

/** Small run-time checks shared by the generated JSON wire models. */
type Guard<T> = (value: unknown) => value is T;
export type Infer<G> = G extends Guard<infer T> ? T : never;
type Fields = Record<string, unknown>;
type Optional<T> = { optional: Guard<T> };
type Members = Record<string, Guard<unknown> | Optional<unknown>>;
type Model<M extends Members> = Fields & {
  [K in keyof M as M[K] extends Optional<unknown> ? never : K]: Infer<M[K]>;
} & {
  [K in keyof M as M[K] extends Optional<unknown> ? K : never]?: M[K] extends Optional<
    infer T
  >
    ? T
    : never;
};

export const text = (value: unknown): value is string => typeof value === "string";
export const integer = (value: unknown): value is number => Number.isSafeInteger(value);
export const bool = (value: unknown): value is boolean => typeof value === "boolean";
export const object = (value: unknown): value is Fields =>
  value !== null && typeof value === "object" && !Array.isArray(value);
export const nonempty = (v: unknown): v is string =>
  typeof v === "string" && v.trim().length > 0;

/** Public parsers validate a private copy, including any nested extension fields. */
export function snapshotInput(value: unknown): unknown {
  try {
    return structuredClone(value);
  } catch (cause) {
    throw new ProtocolError("Expected a JSON snapshot", { cause });
  }
}

// OpenAPI Generator treats a const without an explicit type as unconstrained.
// An unfamiliar untyped constant must fail compilation until it is reviewed.
export const constants = {
  schemaVersion: (value: unknown): value is "1" => value === "1",
};

export function optional<T>(optional: Guard<T>): Optional<T> {
  return { optional };
}
export function nullable<T>(check: Guard<T>): Guard<T | null> {
  return (value): value is T | null => value === null || check(value);
}
export function array<T>(check: Guard<T>): Guard<T[]> {
  return (value): value is T[] => Array.isArray(value) && value.every(check);
}
export function map<T>(check: Guard<T>): Guard<Record<string, T>> {
  return (value): value is Record<string, T> =>
    object(value) && Object.values(value).every(check);
}

/** Resolve model references once, after all generated declarations are initialized. */
export function model<M extends Members>(members: () => M): Guard<Model<M>> {
  let checks: [string, Members[string]][] | undefined;
  return (value): value is Model<M> => {
    if (!object(value)) return false;
    checks ??= Object.entries(members());
    for (const [key, check] of checks) {
      if (!Object.hasOwn(value, key)) {
        if (typeof check === "function") return false;
        continue;
      }
      const validate = typeof check === "function" ? check : check.optional;
      if (!validate(value[key])) return false;
      // OAS 3.1 represents the schema version as a typed or untyped constant.
      if (key === "schemaVersion" && !constants.schemaVersion(value[key])) return false;
    }
    return true;
  };
}
