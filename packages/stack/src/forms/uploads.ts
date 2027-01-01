import { Kind, type TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { fileType } from "elysia";

import type { FormIssue, FormPath } from "../forms";

// Inspect the schema once so ordinary forms never walk the request a second time.
export function hasUploadSchema(schema: unknown, seen = new Set<object>()): boolean {
  if (!schema || typeof schema !== "object" || seen.has(schema)) return false;
  seen.add(schema);
  if (Kind in schema && (schema[Kind] === "File" || schema[Kind] === "Files")) return true;
  return Object.values(schema).some((child) => hasUploadSchema(child, seen));
}

interface Upload {
  schema: TSchema;
  value: unknown;
  path: FormPath;
}

// Use the same first matching union member as TypeBox's decoder. Check the
// original files before transforms can discard or replace them.
function* uploads(
  schema: TSchema,
  value: unknown,
  path: FormPath,
  refs: TSchema[],
): Generator<Upload> {
  if (value == null) return;
  if (schema.$id && !refs.includes(schema)) refs = [...refs, schema];
  switch (schema[Kind]) {
    case "File":
    case "Files":
      yield { schema, value, path };
      return;
    case "Import":
      yield* uploads(schema.$defs[schema.$ref], value, path, [
        ...refs,
        ...Object.values<TSchema>(schema.$defs),
      ]);
      return;
    case "This":
    case "Ref": {
      const target = refs.find((ref) => ref.$id === schema.$ref);
      if (!target) throw new Error("Unresolved upload schema");
      yield* uploads(target, value, path, refs);
      return;
    }
    case "Union": {
      const branch = (schema.anyOf as TSchema[]).find((member) => Value.Check(member, refs, value));
      if (!branch) throw new Error("Unresolved upload union");
      yield* uploads(branch, value, path, refs);
      return;
    }
    case "Intersect":
      for (const member of schema.allOf) yield* uploads(member, value, path, refs);
      return;
    case "Array":
    case "Tuple":
      if (Array.isArray(value)) {
        for (const [index, item] of value.entries()) {
          yield* uploads(
            Array.isArray(schema.items) ? schema.items[index] : schema.items,
            item,
            [...path, index],
            refs,
          );
        }
      }
      return;
    case "Record":
    case "Object": {
      const patterns = Object.entries<TSchema>(schema.patternProperties ?? {}).map(
        ([pattern, member]) => [new RegExp(pattern), member] as const,
      );
      for (const [key, item] of Object.entries(value)) {
        const child = Object.hasOwn(schema.properties ?? {}, key)
          ? schema.properties[key]
          : (patterns.find(([pattern]) => pattern.test(key))?.[1] ?? schema.additionalProperties);
        if (child && typeof child === "object") yield* uploads(child, item, [...path, key], refs);
      }
    }
  }
}

export async function uploadIssues(
  schema: TSchema,
  value: unknown,
  limit: number,
): Promise<FormIssue[]> {
  const issues: FormIssue[] = [];
  for (const upload of uploads(schema, value, [], [])) {
    const { extension, maxItems, maxSize } = upload.schema;
    const files = Array.isArray(upload.value) ? upload.value : [upload.value];
    // Elysia skips zero limits in its truthiness checks.
    if (files.length > maxItems || (maxSize === 0 && files.some((file) => file.size > 0))) {
      issues.push({ path: upload.path, code: "too_big", message: "Upload exceeds the limit." });
    } else if (extension) {
      for (const file of files) {
        try {
          if (await fileType(file, extension, "upload")) continue;
        } catch {
          // Invalid or truncated bytes can throw errors containing the filename.
        }
        issues.push({ path: upload.path, code: "invalid_format", message: "Invalid file type." });
        break;
      }
    }
    if (issues.length >= limit) break;
  }
  return issues;
}
