import type { StaticDecode, TSchema } from "@sinclair/typebox";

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

function issueCode(type: ValueErrorType): FormIssueCode {
  switch (type) {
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

/** Decode JSON Pointer against the original input to distinguish array indices from numeric keys. */
export function typeBoxIssues(
  errors: Iterable<ValueError>,
  input: unknown,
  limit = Infinity,
): FormIssue[] {
  const issues: FormIssue[] = [];
  for (const error of errors) {
    if (issues.length >= limit) break;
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
    issues.push({ path, code: issueCode(error.type), message: error.message });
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
