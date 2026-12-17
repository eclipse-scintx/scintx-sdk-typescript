// Copyright (c) 2026 Contributors to the Eclipse Foundation
// SPDX-License-Identifier: EPL-2.0
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

function readGuards(source) {
  const guards = new Map();
  for (const [, name, body] of source.matchAll(
    /export const is(\w+) = model\(\(\) => \(\{\n([\s\S]*?)\n\}\)\);/g,
  )) {
    const fields = new Map();
    for (const line of body.split("\n")) {
      const match = /^ {2}(\w+): (.+),$/.exec(line);
      if (!match) throw new Error("Invalid generated field in " + name);
      const [, field, check] = match;
      if (fields.has(field))
        throw new Error("Duplicate generated field " + name + "." + field);
      fields.set(field, check);
    }
    if (guards.has(name)) throw new Error("Duplicate generated model " + name);
    guards.set(name, fields);
  }

  return guards;
}

// Compare the original document with the emitted guards. Templates see only
// what the generator recognized, so a template-only check can miss omissions.
export function checkModels(schemas, source) {
  const guards = readGuards(source);

  function model(name, schema) {
    const fields = guards.get(name);
    if (
      !fields ||
      schema.type !== "object" ||
      !schema.properties ||
      schema.anyOf ||
      schema.allOf
    )
      throw new Error("Missing or unsupported model " + name);
    const properties = Object.entries(schema.properties);
    for (const [field, spec] of properties) {
      checkField(
        name + "." + field,
        fields.get(field),
        spec,
        !schema.required?.includes(field),
      );
    }
    if (fields.size !== properties.length)
      throw new Error("Unexpected generated field count for " + name);
  }

  function checkField(path, guard, spec, optional) {
    if (!guard) throw new Error("Missing generated field " + path);
    const wrapped = guard.startsWith("optional(");
    const actual = optional && wrapped ? guard.slice(9, -1) : guard;
    if (optional !== wrapped || actual !== expected(spec, actual, path))
      throw new Error("Unexpected generated guard for " + path);
  }

  function objectGuard(spec, actual, path) {
    if (spec.properties && /^is\w+$/.test(actual)) {
      model(actual.slice(2), spec);
      return actual;
    }
    if (typeof spec.additionalProperties === "object")
      return (
        "map(" +
        expected(spec.additionalProperties, actual.slice(4, -1), path + ".*") +
        ")"
      );
    if (!spec.properties) return "object";
    return scalarGuard(spec, path);
  }

  function expected(spec, actual, path) {
    if (spec.$ref?.startsWith("#/components/schemas/"))
      return "is" + spec.$ref.slice("#/components/schemas/".length);
    if (spec.oneOf && path === "SubmissionCreate.artifact" && spec.oneOf.length === 2) {
      model("PurlInput", spec.oneOf[0]);
      model("DigestInput", spec.oneOf[1]);
      return "isSubmissionCreateArtifact";
    }
    if (spec.oneOf || spec.anyOf || spec.allOf)
      throw new Error("Unsupported composition at " + path);
    if (spec.type === "array")
      return "array(" + expected(spec.items, actual.slice(6, -1), path + "[]") + ")";
    if (spec.type === "object") return objectGuard(spec, actual, path);
    return scalarGuard(spec, path);
  }

  for (const [name, schema] of Object.entries(schemas)) model(name, schema);
}

function scalarGuard(spec, path) {
  if ("const" in spec) {
    if (
      path.endsWith(".schemaVersion") &&
      spec.const === "1" &&
      (spec.type === undefined || spec.type === "string")
    )
      return "constants.schemaVersion";
    throw new Error("Unsupported constant at " + path);
  }
  if (Array.isArray(spec.type) && spec.type.join() === "string,null")
    return "nullable(text)";
  if (spec.type === "string") return "text";
  if (spec.type === "integer") return "integer";
  if (spec.type === "boolean") return "bool";
  throw new Error("Unsupported property shape at " + path);
}

function checkProbe(document, path, operationId) {
  const operation = document.paths?.[path]?.get;
  const response = operation?.responses?.["200"];
  const schema = response?.content?.["application/json"]?.schema;
  if (!schema) throw new Error("Missing JSON response schema for GET " + path);
  if (operation.operationId !== operationId)
    throw new Error(`Expected operationId ${operationId} for GET ${path}`);
  return schema;
}

export function checkDocument(document, source) {
  checkModels(
    {
      ...document.components.schemas,
      HealthProbe: checkProbe(document, "/healthz", "health"),
      ReadyProbe: checkProbe(document, "/readyz", "ready"),
    },
    source,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const document = JSON.parse(readFileSync(process.argv[2], "utf8"));
  checkDocument(document, readFileSync(process.argv[3], "utf8"));
}
