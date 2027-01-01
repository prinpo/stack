import {
  ElysiaCustomStatusResponse,
  InvalidFileType,
  NotFoundError,
  ValidationError,
} from "elysia";
import { EvlogError } from "evlog";

import { isFormErrorBody } from "../forms";

type Field = (string | number)[];

const sources = new Set(["body", "query", "params", "headers", "cookie", "response"]);

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// A TypeBox pointer may name an unexpected property or a user-supplied record
// key. Only follow declared properties and array indices, never the input.
function knownField(schema: unknown, pointer: string): Field | undefined {
  if (!pointer.startsWith("/")) return;
  const field: Field = [];
  for (const token of pointer.slice(1).split("/")) {
    if (!record(schema)) return;
    const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
    if (record(schema.properties) && Object.hasOwn(schema.properties, key)) {
      schema = schema.properties[key];
      field.push(key);
    } else if (
      schema.type === "array" &&
      /^(0|[1-9]\d*)$/.test(key) &&
      Number.isSafeInteger(Number(key))
    ) {
      schema = Array.isArray(schema.items) ? schema.items[Number(key)] : schema.items;
      if (!schema) return;
      field.push(Number(key));
    } else return;
  }
  return field;
}

function fields(error: ValidationError): Field[] {
  const validator: unknown = error.validator;
  const schema = record(validator) ? (validator.schema ?? validator) : undefined;
  // Standard Schema issue paths are untrusted. Do not call .all, which
  // invokes the validator again, including user code and async refinements.
  if (!record(schema) || "~standard" in schema) return [];
  const pointer = error.valueError?.path;
  const path = typeof pointer === "string" && knownField(schema, pointer);
  return path ? [path] : [];
}

function diagnostic(code: string, source: string, fields: Field[], status = 422) {
  return {
    name: "ValidationError",
    message: "Validation failed",
    code,
    status,
    data: { source, fields },
  };
}

export interface RequestFailure {
  error: unknown;
  code?: unknown;
  logged?: Error;
}

// A wrapper's message, stack and internal context can repeat its cause.
// Replace the whole diagnostic without changing the original HTTP error.
export function validationDiagnostic(
  failure: RequestFailure,
  { raw, status, validated }: { raw: boolean; status: number; validated: boolean },
) {
  let { error, code } = failure;
  const seen = new Set<unknown>();
  while (record(error) && !seen.has(error)) {
    seen.add(error);
    const source = error.formSource;
    if (source === "body" || source === "query" || source === "params") {
      // Only Forms projects paths against an explicit field allowlist. An
      // unrelated status(422, ...) can have the same public response shape.
      if (
        error instanceof ElysiaCustomStatusResponse &&
        error.code === 422 &&
        isFormErrorBody(error.response)
      ) {
        return diagnostic(
          "INVALID_FORM",
          source,
          error.response.issues.map((issue) => issue.path),
        );
      }
      if (error instanceof Error) return diagnostic("INVALID_FORM", source, [], 500);
    }
    if (!raw && error instanceof InvalidFileType)
      return diagnostic("INVALID_FILE_TYPE", "body", []);
    if (
      !raw &&
      !EvlogError.isEvlogError(error) &&
      (error instanceof ValidationError || code === "VALIDATION" || error.code === "VALIDATION")
    ) {
      const type = error.type === "header" ? "headers" : error.type;
      const source = typeof type === "string" && sources.has(type) ? type : "unknown";
      return diagnostic(
        "VALIDATION",
        source,
        error instanceof ValidationError ? fields(error) : [],
      );
    }
    error = error.cause;
    code = undefined;
  }

  // Transforms and Standard Schema validators can throw arbitrary errors,
  // and dynamic JSON parsing throws SyntaxError before route assignment.
  if (!raw && !validated && !(failure.error instanceof NotFoundError)) {
    const parse = failure.code === "PARSE" || failure.error instanceof SyntaxError;
    return {
      ...diagnostic(parse ? "PARSE" : "UNKNOWN", parse ? "body" : "unknown", [], status),
      name: "RequestError",
      message: parse ? "Malformed request" : "Request processing failed",
    };
  }
}
