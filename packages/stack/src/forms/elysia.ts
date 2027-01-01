import type { StaticDecode } from "@sinclair/typebox";

import { TransformDecodeError } from "@sinclair/typebox/value";
import {
  ElysiaCustomStatusResponse,
  type Static,
  type TSchema,
  ValidationError,
  getSchemaValidator,
  t,
} from "elysia";
import { applySchemaDefaults } from "elysia/schema";

import {
  type FormErrorBody,
  type FormField,
  type FormIssue,
  type StandardSchemaV1,
  formIssues,
} from "../forms";
import { typeBoxIssues } from "./typebox";
import { hasUploadSchema, uploadIssues } from "./uploads";

const response = {
  422: t.Object({
    code: t.Literal("INVALID_FORM"),
    issues: t.Array(
      t.Object({
        path: t.Array(t.Union([t.String(), t.Integer({ minimum: 0 })])),
        code: t.UnionEnum(["invalid", "invalid_type", "too_small", "too_big", "invalid_format"]),
      }),
      { minItems: 1 },
    ),
  }),
};

const issueLimit = 64;

type Field = string | readonly (string | number | NumberConstructor)[];

function project(issues: readonly FormIssue[], fields: readonly Field[]): FormErrorBody {
  return {
    code: "INVALID_FORM",
    issues: issues.length
      ? issues.map(({ path, code }) => {
          const allowed = fields.some((field) => {
            const pattern = typeof field === "string" ? [field] : field;
            return (
              pattern.length === path.length &&
              pattern.every((key, index) =>
                key === Number ? typeof path[index] === "number" : key === path[index],
              )
            );
          });
          return {
            path: allowed ? [...path] : [],
            code: code === "request_failed" ? "invalid" : code,
          };
        })
      : [{ path: [], code: "invalid" }],
  };
}

// Project before Elysia builds a ValidationError. The dynamic handler skips route
// error hooks and uses toResponse, while compiled routes recognize status responses.
class InvalidForm extends ElysiaCustomStatusResponse<422, FormErrorBody> {
  toResponse() {
    return Response.json(this.response, { status: this.code });
  }
}

function isStandard(schema: StandardSchemaV1 | TSchema): schema is StandardSchemaV1 {
  return "~standard" in schema;
}

function typeBoxValidator(schema: TSchema) {
  const hasUploads = hasUploadSchema(schema);
  const validator = getSchemaValidator(schema, { normalize: "typebox" });
  return async (input: unknown) => {
    const clean = validator.Clean?.(input) ?? input;
    const value = validator.hasDefault ? applySchemaDefaults(validator, clean) : clean;
    if (!validator.Check(value)) {
      return { issues: typeBoxIssues(validator.Errors(value), value, issueLimit) };
    }
    if (hasUploads) {
      const issues = await uploadIssues(schema, value, issueLimit);
      if (issues.length) return { issues };
    }
    try {
      return { value: validator.Decode(value) };
    } catch (error) {
      // Numeric and similar Elysia coercions validate their decoded value.
      // Keep arbitrary transform exceptions on the scrubbed 500 path.
      if (
        !(error instanceof TransformDecodeError) ||
        !(error.error instanceof ValidationError) ||
        error.error.type !== "property" ||
        !error.error.valueError
      )
        throw error;
      const issue = error.error.valueError;
      const path = error.path.replaceAll("~", "~0") + issue.path;
      return { issues: typeBoxIssues([{ ...issue, path }], value, issueLimit) };
    }
  };
}

type PublicField<T> = FormField<T, number | NumberConstructor>;
type Source = "body" | "query" | "params";
type FormOptions<K extends Source, I, O> = { [P in K]: StandardSchemaV1<I, O> } & {
  response: typeof response;
};

function formOptions<K extends Source>(source: K) {
  function options<I, O>(
    schema: StandardSchemaV1<I, O>,
    fields: readonly NoInfer<PublicField<I>>[],
  ): FormOptions<K, I, O>;
  function options<S extends TSchema>(
    schema: S,
    fields: readonly NoInfer<PublicField<Static<S>>>[],
  ): FormOptions<K, Static<S>, StaticDecode<S>>;
  function options(schema: StandardSchemaV1 | TSchema, fields: readonly Field[]) {
    return { response, [source]: formValidator(source, schema, fields) } as FormOptions<
      K,
      unknown,
      unknown
    >;
  }
  return options;
}

/** Only declared fields can appear in the public 422. */
export const formBody = formOptions("body");
export const formQuery = formOptions("query");
export const formParams = formOptions("params");

// Logger metadata stays out of the public response and serialized errors.
function withSource<T extends object>(error: T, source: Source) {
  return Object.defineProperty(error, "formSource", { value: source });
}

function formValidator(
  source: Source,
  schema: StandardSchemaV1 | TSchema,
  fields: readonly Field[],
): StandardSchemaV1 {
  const standard = isStandard(schema) ? schema["~standard"] : undefined;
  const validate = isStandard(schema)
    ? async (input: unknown, options?: StandardSchemaV1.Options) => {
        const result = await schema["~standard"].validate(input, options);
        if (!result.issues) return result;
        return { issues: formIssues(result.issues.slice(0, issueLimit)) };
      }
    : typeBoxValidator(schema);
  return {
    "~standard": {
      version: 1,
      vendor: "typebox",
      ...standard,
      async validate(input, options) {
        let result;
        try {
          result = await validate(input, options);
        } catch {
          // Validators can throw messages and causes containing secrets.
          throw withSource(new Error("Form validation failed"), source);
        }
        if (result.issues)
          throw withSource(new InvalidForm(422, project(result.issues, fields)), source);
        return { value: result.value };
      },
    },
  };
}
