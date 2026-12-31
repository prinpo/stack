---
title: Headless forms and safe validation responses
description: Validate with Standard Schema or TypeBox, declare typed Elysia 422s, and render field or form errors from Eden and Query.
type: reference
topics: [forms, validation, errors, zod, typebox, eden, i18n]
related:
  title: Related
  links: [backend.md, database.md, eden-query.md, logger.md, jobs.md, i18n.md]
---

# Headless forms

Use `@prinpo/stack/forms` with plain values, your form library or a native HTML form. The entry point has no runtime dependencies. Applications choose when to validate, how to collect values, when to clear errors and how to render them. The optional server helper lives in `@prinpo/stack/forms/elysia`.

## Try a complete request

This example runs in Bun, in memory, without a listener or React. It exercises the public route contract even when a caller skips browser validation.

```ts
import { treaty } from "@prinpo/stack/client";
import { getFieldMessages, isFormError, parseFormError, validateForm } from "@prinpo/stack/forms";
import { formBody } from "@prinpo/stack/forms/elysia";
import { z } from "@prinpo/stack/forms/zod";
import { Elysia } from "@prinpo/stack/server";

const input = z.object({ name: z.string().trim().min(1, "Give the notebook a name.") });
const app = new Elysia().post("/notebooks", ({ body }) => body, formBody(input, ["name"]));
const api = treaty(app);

const result = await validateForm(input, { name: "  Work  " });
if (result.issues) throw new Error("Expected valid input");
const success = await api.notebooks.post(result.value);
if (success.data?.name !== "Work") throw new Error("Expected trimmed name");

const { error } = await api.notebooks.post({ name: " " });
if (!isFormError(error)) throw new Error("Expected a form error");
const messages = getFieldMessages(parseFormError(error), "name", ({ code }) =>
  code === "too_small" ? "Give the notebook a name." : undefined,
);
if (messages[0] !== "Give the notebook a name.") throw new Error("Expected field feedback");
```

In a split application put `input` in a shared module, keep the Elysia route on the server and [import the app type](backend.md) into the browser. The same schema can be the `input` of a [job](jobs.md). Import `z` from `@prinpo/stack/forms/zod` in the shared module to keep the Jobs runtime out of the browser. The full-stack example shares its message schema between the formatting form on `/queries`, the HTTP endpoint and the worker.

## Validate values

`await validateForm(schema, raw, options?)` accepts [Standard Schema](https://standardschema.dev/) validators including [Zod](https://zod.dev/) and [Drizzle-derived schemas](database.md#optional-table-derived-validation). It passes optional Standard Schema validation options through and returns either `{ value }` with the inferred transformed output or `{ issues }`. Thrown exceptions and rejected promises propagate. Handle operational failures separately. Use `StandardSchemaV1.InferInput<typeof schema>` and `StandardSchemaV1.InferOutput<typeof schema>` from the forms entry point to distinguish them. Keep database connections and private refinements server-side.

Elysia infers the route body from the schema output, and Eden uses that type for requests. Prefer same-shape transforms such as trimming for shared route schemas. With `z.string().transform(Number)`, Eden would require a number while the server expects a string. Instead, use that transform locally and send its result to a `z.number()` route, or use a string wire schema and convert in the handler.

```ts
const data = new FormData(form);
const raw = { name: data.get("name"), tags: data.getAll("tags") };
const result = await validateForm(schema, raw);
if (result.issues) {
  showErrors(result.issues);
} else {
  save(result.value);
}
```

You own conversion of strings, files, repeated inputs and nested fields. To reuse a native validator result, pass its issues to `formIssues(issues)`. Both helpers keep local custom messages and issue order. Only display trusted local messages as text. Never serialize local issues to an untrusted caller.

For [TypeBox](https://github.com/sinclairzx81/typebox), the optional browser entry exposes native `Type`, `Static`, `StaticDecode`, `TSchema`, `FormatRegistry`, `typeBoxIssues(errors, input, limit?)` for a native error iterator and synchronous `validateTypeBox(schema, raw)`. It uses TypeBox decoding, including transforms. An isolated browser has its own format registry. For example, `Type.String({ format: "email" })` can report an unknown format for a valid address even when Elysia accepts it. Register your own predicate with `FormatRegistry.Set("email", isEmail)` or use a shared Zod validator. Keep Elysia-specific coercion and HTTP parsing on the server.

```ts
import { getFieldMessages } from "@prinpo/stack/forms";
import { Type, validateTypeBox } from "@prinpo/stack/forms/typebox";

const schema = Type.Object({
  lines: Type.Array(Type.Object({ quantity: Type.Integer({ minimum: 1 }) })),
});
const result = validateTypeBox(schema, { lines: [{ quantity: 0 }] });
const messages = getFieldMessages(result.issues, ["lines", 0, "quantity"]);
```

## Declare safe HTTP failures

Native Elysia validation remains the default. Native 422s can include submitted values and lose paths in production. For public forms, pass `formBody(schema, fields)` as the route options. It supplies `body` and an explicit `response[422]` for Eden. Use the complete options together. The second argument is a public field allowlist, checked against the schema input through five levels. Use literal string keys or segment tuples. `Number` matches an array index and a numeric literal matches one specific index. Use `[]` for form-only feedback.

```ts
import { formBody } from "@prinpo/stack/forms/elysia";
import { Elysia, t } from "@prinpo/stack/server";

const body = t.Object({ lines: t.Array(t.Object({ title: t.String({ minLength: 1 }) })) });
const options = formBody(body, [["lines", Number, "title"]]);
const app = new Elysia().post("/lines", ({ body }) => body.lines, options);
```

A blank first title yields HTTP 422 with this body in development and production.

```json
{ "code": "INVALID_FORM", "issues": [{ "path": ["lines", 0, "title"], "code": "too_small" }] }
```

Only approved paths and known codes cross the boundary. The first 64 issues are returned in order. Other paths become `[]` so untrusted record keys stay private. The helper projects only this body validator's failures. Throwing validators receive a generic 500 without the original message or cause. Malformed JSON, headers, query, cookies, other validators and application errors keep their native handling and can still contain private data. Use a separate error policy if combining them with a form route. Use [logging](logger.md) for private diagnostics. Avoid putting secrets in custom errors, request URLs or log fields.

| Code                   | Meaning                                                                          |
| ---------------------- | -------------------------------------------------------------------------------- |
| `too_small`, `too_big` | Recognized size, length or range failure                                         |
| `invalid_type`         | Wrong type or missing required value                                             |
| `invalid_format`       | Recognized pattern or format failure                                             |
| `invalid`              | Other rule, custom refinement or union failure, including Elysia coercion unions |

The helper wraps the body as a Standard Schema and projects errors before Elysia serializes them, including in dynamic mode. For TypeBox it uses Elysia's schema validator with TypeBox cleaning, defaults and decoding. Use explicit coercions such as `t.Numeric()`. The wrapper does not inherit app-specific sanitizers, model references or schema documentation. Use native body validation for Elysia `File` and `Files` schemas, which require the framework's upload checks. The helper rejects these schemas at setup. Keep the original validator for local validation and schema-specific APIs. If adding response schemas, merge `response: { ...options.response, 200: successSchema }`. Reserve 422 for the form. Elysia constrains the context status helper to declared statuses, so import `status` from `@prinpo/stack/server` for additional inferred statuses. Earlier response-producing error hooks or overriding these options can replace the contract.

## Render field and form messages

`isFormError(error)` narrows Eden's `{ status: 422, value }` and `isFormErrorBody(body)` narrows decoded JSON. `parseFormError(error, fallback?)` accepts either shape. Call it on failure. Unknown, malformed, native validation and transport errors produce one `request_failed` form issue with safe fallback text. For [application-declared failures](logger.md), check `isStructuredApiError` first and handle your known statuses and codes explicitly.

`FormIssue` has `path`, `code` and `message`. `getFieldMessages(issues, field, format?)` matches an exact path. A string is one literal key, including dots, slashes or brackets. Use `["items", 0, "name"]` for arrays. `"0"` is a string key. Standard Schema `{ key }` segments unwrap and symbols become form issues. `getFormMessages(issues, format?)` selects only the empty path. Both return all matching messages, including repeats. Render a summary for fields your screen omits.

For [Eden Query](eden-query.md), read the mutation's error or use native callbacks. Here `t` can come from [application translations](i18n.md). Format during rendering to reflect a locale change. Returning `undefined` keeps the default text.

```tsx
const save = useMutation(eden.notebooks.post.mutationOptions());
const issues = save.isError ? parseFormError(save.error, t("saveFailed")) : [];
const nameErrors = getFieldMessages(issues, "name", ({ code }) =>
  code === "too_small" ? t("nameRequired") : undefined,
);
const summary = getFormMessages(issues);
```

The example notebook form on `/` connects these messages to an input and clears the previous failure on edit. Submit spaces to exercise the server's Drizzle/Zod validation.
