import type { StaticDecode, TSchema } from "@sinclair/typebox";

import { Kind, TypeRegistry } from "@sinclair/typebox";
import { type ValueError, ValueErrorType } from "@sinclair/typebox/errors";
import { TransformDecodeCheckError, Value } from "@sinclair/typebox/value";

import type { FormIssue, FormIssueCode, FormResult } from "../forms";

export {
  FormatRegistry,
  Type,
  type Static,
  type StaticDecode,
  type TSchema,
} from "@sinclair/typebox";

function issueCode({ type, schema, value }: ValueError): FormIssueCode {
  switch (type) {
    case ValueErrorType.Kind: {
      const kind = schema[Kind];
      if (kind !== "File" && kind !== "Files") return "invalid";
      const check = TypeRegistry.Get(kind);
      if (!check || !check({}, value)) return "invalid_type";
      if (!check({ minItems: schema.minItems, minSize: schema.minSize }, value)) return "too_small";
      if (!check({ maxItems: schema.maxItems, maxSize: schema.maxSize }, value)) return "too_big";
      return "invalid_format";
    }
    case ValueErrorType.StringMinLength:
    case ValueErrorType.IntegerMinimum:
    case ValueErrorType.NumberMinimum:
    case ValueErrorType.ArrayMinItems:
      return "too_small";
    case ValueErrorType.StringMaxLength:
    case ValueErrorType.IntegerMaximum:
    case ValueErrorType.NumberMaximum:
    case ValueErrorType.ArrayMaxItems:
      return "too_big";
    case ValueErrorType.StringFormat:
    case ValueErrorType.StringPattern:
      return "invalid_format";
    case ValueErrorType.String:
    case ValueErrorType.Integer:
    case ValueErrorType.Number:
    case ValueErrorType.Boolean:
    case ValueErrorType.Object:
    case ValueErrorType.Array:
    case ValueErrorType.ObjectRequiredProperty:
      return "invalid_type";
    default:
      return "invalid";
  }
}

// Only expand a union with a shared, unique literal discriminator. Other
// unions (including coercions) retain their single, branch-neutral error.
function discriminatedErrors(error: ValueError) {
  if (error.type !== ValueErrorType.Union || !error.value || typeof error.value !== "object")
    return;
  const members: TSchema[] = error.schema.anyOf;
  for (const key of Object.keys(members[0]?.properties ?? {})) {
    if (!Object.hasOwn(error.value, key)) continue;
    if (
      !members.every(
        (member) =>
          member.required?.includes(key) && member.properties?.[key]?.[Kind] === "Literal",
      )
    )
      continue;
    const tags = members.map((member) => member.properties[key].const);
    if (new Set(tags).size !== tags.length) continue;
    const index = tags.indexOf(Reflect.get(error.value, key));
    if (index >= 0) return error.errors[index];
  }
}

function* fieldErrors(errors: Iterable<ValueError>): Generator<ValueError> {
  for (const error of errors) {
    const nested = discriminatedErrors(error);
    if (nested) yield* fieldErrors(nested);
    else yield error;
  }
}

/** Decode JSON Pointer against the original input to distinguish array indices from numeric keys. */
export function typeBoxIssues(
  errors: Iterable<ValueError>,
  input: unknown,
  limit = Infinity,
): FormIssue[] {
  const issues: FormIssue[] = [];
  const missingUploads = new Set<string>();
  for (const error of fieldErrors(errors)) {
    if (issues.length >= limit) break;
    // TypeBox emits both ObjectRequiredProperty and Kind for a missing upload.
    const kind = error.schema[Kind];
    if (error.value === undefined && (kind === "File" || kind === "Files")) {
      if (missingUploads.has(error.path)) continue;
      missingUploads.add(error.path);
    }
    let parent = input;
    const path = error.path
      .split("/")
      .slice(1)
      .map((part) => {
        const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
        const segment = Array.isArray(parent) ? Number(key) : key;
        parent =
          parent && typeof parent === "object" && Object.hasOwn(parent, key)
            ? Reflect.get(parent, key)
            : undefined;
        return segment;
      });
    issues.push({ path, code: issueCode(error), message: error.message });
  }
  return issues;
}

export function validateTypeBox<S extends TSchema>(
  schema: S,
  input: unknown,
): FormResult<StaticDecode<S>> {
  try {
    return { value: Value.Decode(schema, input) };
  } catch (error) {
    if (!(error instanceof TransformDecodeCheckError)) throw error;
    return { issues: typeBoxIssues(Value.Errors(schema, input), input) };
  }
}
