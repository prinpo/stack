import type { StandardSchemaV1 } from "@prinpo/stack/forms";

import { formBody, formParams, formQuery } from "@prinpo/stack/forms/elysia";
import { logger } from "@prinpo/stack/logger/elysia";
import { Elysia, ValidationError, t } from "@prinpo/stack/server";

const secret = "PRIVATE";
const field = t.String({ minLength: 15 });
const nested = new ValidationError("body", t.Object({ passphrase: field }), { passphrase: secret });
const wrapper = new Error("outer " + secret, { cause: new Error(secret, { cause: nested }) });
wrapper.stack = "stack " + secret;
const capture = (stage: string, value: unknown) => console.log(JSON.stringify({ stage, value }));
const logging = logger({
  rawValidationErrors: true,
  keep(ctx) {
    capture("keep", ctx);
  },
  enrich(ctx) {
    capture("enrich", ctx);
  },
  drain(ctx) {
    capture("drain", ctx);
  },
  plugins: [
    {
      name: "observe",
      onRequestStart(ctx) {
        capture("start", ctx.request);
        capture("headers", ctx.headers);
      },
      onRequestFinish(ctx) {
        capture("finish", ctx);
      },
    },
  ],
});
const throwingSchema: StandardSchemaV1 = {
  "~standard": {
    vendor: "fixture",
    version: 1,
    validate(value) {
      throw new Error(JSON.stringify(value));
    },
  },
};
const decoder = t
  .Transform(t.String())
  .Decode((value) => {
    throw new Error("supplied: " + value);
  })
  .Encode(String);
const app = new Elysia({ aot: process.argv[2] === "true" })
  .use(logging)
  .post("/body/:id", () => 1, { body: t.Object({ items: t.Array(t.Object({ "a~/b": field })) }) })
  .get("/query/:id", () => 1, { query: t.Object({ search: field }) })
  .get("/params/:id", () => 1, { params: t.Object({ id: field }) })
  .get("/headers/:id", () => 1, {
    headers: t.Object({ "x-probe": field }, { additionalProperties: true }),
  })
  .post("/multipart/:id", () => 1, { body: t.Object({ upload: t.File({ maxSize: 1 }) }) })
  .post("/forms/:id", () => 1, formBody(t.Object({ name: field }), ["name"]))
  .get("/form-query/:id", () => 1, formQuery(t.Object({ search: field }), ["search"]))
  .get("/form-params/:id", () => 1, formParams(t.Object({ id: field }), ["id"]))
  .post("/form-crash/:id", () => 1, formBody(t.Object({ name: decoder }), ["name"]))
  .post("/decode/:id", () => 1, { body: t.Object({ name: decoder }) })
  .post("/standard/:id", () => 1, { body: throwingSchema })
  .post("/parse/:id", () => 1, { body: t.Object({ name: t.String() }) })
  .post("/record/:id", () => 1, { body: t.Record(t.String(), field) })
  .get("/nested/:id", () => {
    throw wrapper;
  })
  .get("/api/:id", ({ apiError }) =>
    apiError(409, {
      message: "Conflict",
      code: "CONFLICT",
      cause: wrapper,
      internal: { detail: secret },
    }),
  )
  .get("/ordinary/:id", () => {
    throw new Error("ordinary diagnostic");
  });
const form = new FormData();
form.set("upload", new File([secret], secret + ".txt"));
const json = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
const cases: [string, RequestInit?][] = [
  ["body", json({ items: [{ "a~/b": secret }] })],
  ["query"],
  ["params"],
  ["headers"],
  ["multipart", { method: "POST", body: form }],
  ["forms", json({ name: secret })],
  ["form-query"],
  ["form-params"],
  ["form-crash", json({ name: secret })],
  ["decode", json({ name: secret })],
  ["standard", json({ name: secret })],
  ["parse", { ...json(null), body: "{" + secret }],
  ["record", json({ [secret]: secret })],
  ["nested"],
  ["api"],
  ["ordinary"],
];
for (const [path, init = {}] of cases) {
  const value = path === "ordinary" ? "normal" : secret;
  const headers = new Headers(init.headers);
  headers.set("x-request-id", value + "-id");
  headers.set("x-probe", value);
  headers.set("referer", "http://localhost/?" + value);
  const response = await app.handle(
    new Request("http://localhost/" + path + "/" + value + "?search=" + value, {
      ...init,
      headers,
    }),
  );
  capture("status", { path, status: response.status });
}
