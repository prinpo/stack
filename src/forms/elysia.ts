import type { StaticDecode } from "@sinclair/typebox";

import {
  ElysiaCustomStatusResponse,
  type Static,
  type TSchema,
  getSchemaValidator,
  t,
} from "elysia";
import { applySchemaDefaults, hasType } from "elysia/schema";

import { type FormErrorBody, type FormIssue, type StandardSchemaV1, formIssues } from "../forms";
import { typeBoxIssues } from "./typebox";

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
  if (hasType("File", schema) || hasType("Files", schema)) {
    throw new TypeError("Use native Elysia body validation for File and Files schemas");
  }
  const validator = getSchemaValidator(schema, { normalize: "typebox" });
  return (input: unknown) => {
    const clean = validator.Clean?.(input) ?? input;
    const value = validator.hasDefault ? applySchemaDefaults(validator, clean) : clean;
    if (!validator.Check(value)) {
      return { issues: typeBoxIssues(validator.Errors(value), value, issueLimit) };
    }
    return { value: validator.Decode(value) };
  };
}

type Index = number | NumberConstructor;
// Keep recursive schemas finite while accepting deeper declared paths.
type FieldPath<T, Depth extends unknown[] = []> = Depth["length"] extends 5
  ? readonly (string | Index)[]
  : unknown extends T
    ? readonly (string | Index)[]
    : T extends readonly (infer Item)[]
      ? readonly [Index] | readonly [Index, ...FieldPath<Item, [...Depth, unknown]>]
      : T extends object
        ? {
            [K in keyof T & string]:
              | readonly [K]
              | readonly [K, ...FieldPath<T[K], [...Depth, unknown]>];
          }[keyof T & string]
        : never;

type PublicField<T> = T extends unknown
  ? (unknown extends T ? string : keyof T & string) | FieldPath<T>
  : never;

type FormOptions<I, O> = { body: StandardSchemaV1<I, O>; response: typeof response };

/** Elysia route options for a form. Only declared fields can appear in the public 422. */
export function formBody<I, O>(
  schema: StandardSchemaV1<I, O>,
  fields: readonly NoInfer<PublicField<I>>[],
): FormOptions<I, O>;
export function formBody<S extends TSchema>(
  schema: S,
  fields: readonly NoInfer<PublicField<Static<S>>>[],
): FormOptions<Static<S>, StaticDecode<S>>;
export function formBody(
  schema: StandardSchemaV1 | TSchema,
  fields: readonly Field[],
): FormOptions<unknown, unknown> {
  const standard = isStandard(schema) ? schema["~standard"] : undefined;
  const validate = isStandard(schema)
    ? async (input: unknown, options?: StandardSchemaV1.Options) => {
        const result = await schema["~standard"].validate(input, options);
        if (!result.issues) return result;
        return { issues: formIssues(result.issues.slice(0, issueLimit)) };
      }
    : typeBoxValidator(schema);
  return {
    response,
    body: {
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
            throw new Error("Form validation failed");
          }
          if (result.issues) throw new InvalidForm(422, project(result.issues, fields));
          return { value: result.value };
        },
      },
    },
  };
}
