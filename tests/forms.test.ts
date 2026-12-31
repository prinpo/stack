import { treaty } from "@prinpo/stack/client";
import {
  type FormErrorBody,
  type StandardSchemaV1,
  formIssues,
  getFieldMessages,
  getFormMessages,
  isFormError,
  isFormErrorBody,
  parseFormError,
  validateForm,
} from "@prinpo/stack/forms";
import { formBody } from "@prinpo/stack/forms/elysia";
import { Type, validateTypeBox } from "@prinpo/stack/forms/typebox";
import { z } from "@prinpo/stack/forms/zod";
import { logger } from "@prinpo/stack/logger/elysia";
import { QueryClient, createEdenOptionsProxy } from "@prinpo/stack/query";
import { Elysia, status, t } from "@prinpo/stack/server";
import { spawnSync } from "node:child_process";
import { expect, expectTypeOf, test, vi } from "vite-plus/test";

test("local validation returns transformed output and keeps multiple custom messages", async () => {
  const schema = z
    .object({
      items: z.array(z.string().trim().min(2, "Too short").regex(/^a/, "Start with a")),
    })
    .transform(async ({ items }) => items.length);
  const bad = await validateForm(schema, { items: ["a1", " "] });
  expect(getFieldMessages(bad.issues, ["items", 1])).toEqual(["Too short", "Start with a"]);
  expect(getFieldMessages(bad.issues, ["items", "1"])).toEqual([]);
  expect(getFieldMessages(bad.issues, "items.1")).toEqual([]);
  expect(
    getFieldMessages(bad.issues, ["items", 1], ({ code }) =>
      code === "too_small" ? "Za krótki" : undefined,
    ),
  ).toEqual(["Za krótki", "Start with a"]);
  const good = await validateForm(schema, { items: ["a1"] });
  if (good.issues) throw new Error("Expected valid items");
  expectTypeOf(good.value).toEqualTypeOf<number>();
  expect(good.value).toBe(1);
  expect(getFormMessages(good.issues)).toEqual([]);
});

test("Standard Schema accepts wrapped keys, form issues, literal dots and library options", async () => {
  const issues = formIssues([
    { path: [{ key: "a.b" }, { key: 0 }], message: "Nested" },
    { path: ["a.b"], message: "Literal" },
    { message: "Mismatch" },
    { path: [Symbol()], message: "Unaddressable" },
  ]);
  expect(getFieldMessages(issues, ["a.b", 0])).toEqual(["Nested"]);
  expect(getFieldMessages(issues, "a.b")).toEqual(["Literal"]);
  expect(getFormMessages(issues)).toEqual(["Mismatch", "Unaddressable"]);
  const schema: StandardSchemaV1 = {
    "~standard": {
      version: 1,
      vendor: "fixture",
      validate: async (_, options) => {
        throw new Error(String(options?.libraryOptions?.failure));
      },
    },
  };
  await expect(
    validateForm(schema, null, { libraryOptions: { failure: "validator bug" } }),
  ).rejects.toThrow("validator bug");
});

test("TypeBox decodes transforms and JSON Pointer keys without loading Elysia in a browser", () => {
  const number = Type.Transform(Type.String()).Decode(Number).Encode(String);
  const decoded = validateTypeBox(number, "42");
  if (decoded.issues) throw new Error("Expected valid number");
  expectTypeOf(decoded.value).toEqualTypeOf<number>();
  expect(decoded.value).toBe(42);
  const schema = Type.Object({ "a~/b": Type.Array(Type.Object({ "0": Type.String() })) });
  const result = validateTypeBox(schema, { "a~/b": [{ "0": 4 }] });
  expect(result.issues).toMatchObject([{ path: ["a~/b", 0, "0"], code: "invalid_type" }]);
});

test("unknown errors and malformed envelopes never supply display copy", () => {
  const value = {
    code: "INVALID_FORM",
    issues: [{ path: ["name"], code: "too_small", message: "private" }],
  };
  expect(isFormErrorBody(value)).toBe(true);
  expect(parseFormError(value)).toEqual([
    { path: ["name"], code: "too_small", message: "The value is too small or too short." },
  ]);
  for (const error of [
    null,
    undefined,
    new Error("private"),
    { status: 500, value },
    { status: 422, value: { type: "validation", on: "body", found: "private" } },
    { status: 422, value: { ...value, issues: [] } },
    { status: 422, value: { ...value, issues: [{ code: "constructor", path: [] }] } },
    { status: 422, value: { ...value, issues: [{ code: "invalid", path: [-1] }] } },
    { status: 422, value: { ...value, issues: [...value.issues, null] } },
  ]) {
    expect(isFormError(error)).toBe(false);
    expect(getFormMessages(parseFormError(error, "Retry"))).toEqual(["Retry"]);
  }
});

test("Eden Query receives the typed 422 and decoded successes through shared setup", async () => {
  const events: unknown[] = [];
  const setup = new Elysia({ name: "setup" }).use(
    logger({
      silent: true,
      persistence: false,
      drain: ({ event }) => {
        events.push(event);
      },
    }),
  );
  const schema = z.object({ name: z.string().trim().min(8) });
  const routes = new Elysia()
    .use(setup)
    .post("/save", ({ body }) => body, formBody(schema, ["name"]));
  const app = new Elysia().use(setup).use(routes);
  const api = treaty(app);
  const eden = createEdenOptionsProxy<typeof app>({ client: api });
  const client = new QueryClient();
  const options = eden.save.post.mutationOptions({
    onError(error) {
      if (error.status !== 422) throw error;
      expectTypeOf(error.value).toEqualTypeOf<FormErrorBody>();
      expect(isFormError(error)).toBe(true);
      expect(getFieldMessages(parseFormError(error), "name", ({ code }) => code)).toEqual([
        "too_small",
      ]);
    },
  });
  const expected = {
    status: 422,
    value: { code: "INVALID_FORM", issues: [{ path: ["name"], code: "too_small" }] },
  };
  try {
    const mutation = client.getMutationCache().build(client, options);
    await expect(mutation.execute({ name: "private" })).rejects.toMatchObject(expected);
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(JSON.stringify(events)).not.toContain("private");
    const result = await api.save.post({ name: "  long enough " });
    expectTypeOf(result.data).toEqualTypeOf<{ name: string } | null>();
    expect(result.data).toEqual({ name: "long enough" });
  } finally {
    client.clear();
  }
});

test.each([
  ["development", "true"],
  ["production", "true"],
  ["production", "false"],
])("Elysia projects only approved fields in %s with ELYSIA_AOT=%s", (mode, aot) => {
  const run = spawnSync(
    "bun",
    [
      "--no-env-file",
      "-e",
      `
    import {Elysia, t} from "@prinpo/stack/server";
    import {formBody} from "@prinpo/stack/forms/elysia";
    import {z} from "@prinpo/stack/forms/zod";
    let calls=0;
    const standard={"~standard":{version:1,vendor:"fixture",async validate(value){
      calls++;
      return {issues:[
        {path:[{key:"items"},0,"name"],message:value.secret,code:"too_small"},
        {path:["items",0,"name"],message:"internal",code:value.secret},
        {path:[value.secret],message:"private key"},
        {message:"private form error"},
      ]};
    }}};
    const schema=t.Object({items:t.Array(t.Object({"a~/b":t.String({minLength:10,error:"private"})}))});
    const decoder=t.Transform(t.String()).Decode(value=>{throw new Error("bad input "+value)}).Encode(String);
    const app = new Elysia()
      .post("/decode",()=>1,formBody(t.Object({secret:decoder}),["secret"]))
      .post("/standard",()=>1,formBody(standard,[["items", Number, "name"]]))
      .post("/type",()=>1,formBody(schema,[["items",Number,"a~/b"]]))
      .post("/native",()=>1,{body:schema})
      .post("/bug",()=>1,formBody(z.object({secret:z.string().refine(()=>{throw Error("private")})}),["secret"]));
    async function post(route) {
      const res = await app.handle(new Request("http://localhost/"+route,{
        method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({secret:"private",items:[{"a~/b":"private"},{"a~/b":"short"}]})
      }));
      return [res.status,await res.text()];
    }
    const result = await Promise.all(["standard","type","native","bug","decode"].map(post));
    console.log(JSON.stringify({calls,result}));
  `,
    ],
    { env: { ...process.env, NODE_ENV: mode, ELYSIA_AOT: aot }, encoding: "utf8" },
  );
  expect(run.status, run.stderr).toBe(0);
  const {
    calls,
    result: [standard, type, native, bug, decode],
  } = JSON.parse(run.stdout);
  expect(calls).toBe(1);
  expect(standard).toEqual([
    422,
    JSON.stringify({
      code: "INVALID_FORM",
      issues: [
        { path: ["items", 0, "name"], code: "too_small" },
        { path: ["items", 0, "name"], code: "invalid" },
        { path: [], code: "invalid" },
        { path: [], code: "invalid" },
      ],
    }),
  ]);
  expect(type).toEqual([
    422,
    JSON.stringify({
      code: "INVALID_FORM",
      issues: [
        { path: ["items", 0, "a~/b"], code: "too_small" },
        { path: ["items", 1, "a~/b"], code: "too_small" },
      ],
    }),
  ]);
  expect(native[0]).toBe(422);
  expect(native[1]).not.toContain("INVALID_FORM");
  expect(decode[0]).toBe(500);
  expect(decode[1]).not.toContain("private");
  expect(bug[0]).toBe(500);
  expect(bug[1]).not.toContain("private");
});

test("unrelated statuses and parse failures keep their native handling", async () => {
  const app = new Elysia().post(
    "/form",
    () => status(409, "duplicate"),
    formBody(t.Object({ name: t.String() }), ["name"]),
  );
  const post = (body: string) =>
    app.handle(
      new Request("http://localhost/form", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      }),
    );
  expect((await post("{")).status).toBe(400);
  expect((await post('{"name":"test"}')).status).toBe(409);
});

test.each([true, false])(
  "throwing validators keep private input out of responses and evlog with aot %s",
  async (aot) => {
    const events: unknown[] = [];
    const fail = (value: string): never => {
      throw new Error("bad input " + value, { cause: new Error(value) });
    };
    const app = new Elysia({ aot })
      .use(
        logger({
          silent: true,
          persistence: false,
          drain: ({ event }) => {
            events.push(event);
          },
        }),
      )
      .post("/zod", () => 1, formBody(z.object({ secret: z.string().refine(fail) }), ["secret"]))
      .post(
        "/type",
        () => 1,
        formBody(t.Object({ secret: t.Transform(t.String()).Decode(fail).Encode(String) }), [
          "secret",
        ]),
      )
      .post(
        "/invalid",
        () => 1,
        formBody(t.Object({ secret: t.String({ minLength: 10 }) }), ["secret"]),
      );
    for (const path of ["zod", "type", "invalid"]) {
      const res = await app.handle(
        new Request("http://localhost/" + path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: '{"secret":"PRIVATE"}',
        }),
      );
      expect(res.status).toBe(path === "invalid" ? 422 : 500);
      expect(await res.text()).not.toContain("PRIVATE");
    }
    await vi.waitFor(() => expect(events).toHaveLength(3));
    expect(JSON.stringify(events)).not.toContain("PRIVATE");
  },
);

test("TypeBox applies defaults, cleans additional keys, and decodes once", async () => {
  const decode = vi.fn(Number);
  const schema = t.Object({
    amount: t.Transform(t.String()).Decode(decode).Encode(String),
    currency: t.String({ default: "EUR" }),
  });
  const app = new Elysia().post("/pay", ({ body }) => body, formBody(schema, ["amount"]));
  const result = await app.handle(
    new Request("http://localhost/pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"amount":"25","extra":"discard"}',
    }),
  );
  expect(await result.json()).toEqual({ amount: 25, currency: "EUR" });
  expect(decode).toHaveBeenCalledTimes(1);
  expect(() => formBody(t.Object({ upload: t.File() }), ["upload"])).toThrow("native Elysia");
});

test("malformed collections stay validation failures and large responses are bounded", async () => {
  const app = new Elysia().post(
    "/lines",
    () => 1,
    formBody(
      t.Object({
        lines: t.Array(t.Object({ title: t.String({ minLength: 2 }) })),
      }),
      ["lines", ["lines", Number, "title"]],
    ),
  );
  const post = async (input: unknown) => {
    const res = await app.handle(
      new Request("http://localhost/lines", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      }),
    );
    expect(res.status).toBe(422);
    const value: unknown = await res.json();
    if (!isFormErrorBody(value)) throw new Error("Missing issues");
    return value.issues;
  };
  expect(await post(null)).toEqual([{ path: [], code: "invalid_type" }]);
  expect(await post({ lines: "private" })).toEqual([{ path: ["lines"], code: "invalid_type" }]);
  expect(await post({ lines: Array.from({ length: 100 }, () => ({ title: "" })) })).toHaveLength(
    64,
  );
});
