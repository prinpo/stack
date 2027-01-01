import { type Treaty, treaty } from "@prinpo/stack/client";
import {
  type FormDictionary,
  type FormErrorBody,
  type FormIssueMap,
  formMessages,
  getFieldMessages,
  getFormMessages,
  mapFormIssues,
  parseFormError,
} from "@prinpo/stack/forms";
import { formBody, formParams, formQuery } from "@prinpo/stack/forms/elysia";
import { validateTypeBox } from "@prinpo/stack/forms/typebox";
import { z } from "@prinpo/stack/forms/zod";
import { Elysia, t } from "@prinpo/stack/server";
import { expect, expectTypeOf, test } from "vite-plus/test";

const paramsSchema = t.Object({ id: t.Numeric() });
const querySchema = z.object({ search: z.string().trim().min(2), secret: z.string().optional() });

test.each([true, false])(
  "params and query decode and project only allowed inputs, aot %s",
  async (aot) => {
    const app = new Elysia({ aot }).get(
      "/items/:id",
      ({ params, query }) => {
        expectTypeOf(params.id).toEqualTypeOf<number>();
        expectTypeOf(query.search).toEqualTypeOf<string>();
        return { id: params.id, search: query.search };
      },
      { ...formParams(paramsSchema, ["id"]), ...formQuery(querySchema, ["search"]) },
    );
    const api = treaty(app);
    const items = api.items({ id: "12" });
    type Failure = Extract<Treaty.Error<typeof items.get>, { status: 422 }>;
    expectTypeOf<Failure["value"]>().toEqualTypeOf<FormErrorBody>();
    expect((await items.get({ query: { search: " valid " } })).data).toEqual({
      id: 12,
      search: "valid",
    });
    const bad = await items.get({ query: { search: " ", secret: "PRIVATE" } });
    expect(bad.error?.value).toEqual({
      code: "INVALID_FORM",
      issues: [{ path: ["search"], code: "too_small" }],
    });
    const badPath = await api.items({ id: "PRIVATE" }).get({ query: { search: "ok" } });
    expect(badPath.error?.value).toEqual({
      code: "INVALID_FORM",
      issues: [{ path: ["id"], code: "invalid" }],
    });
  },
);

test("logger source is internal on validation and operational failures", async () => {
  const query = formQuery(querySchema, ["search"]).query;
  await expect(query["~standard"].validate({})).rejects.toMatchObject({
    formSource: "query",
    code: 422,
  });
  const params = formParams(
    z.object({
      id: z.string().refine(() => {
        throw Error("PRIVATE");
      }),
    }),
    ["id"],
  ).params;
  await expect(params["~standard"].validate({ id: "PRIVATE" })).rejects.toMatchObject({
    formSource: "params",
    message: "Form validation failed",
  });
});

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
function upload(bytes: BlobPart = png, type = "image/png") {
  return new File([bytes], "PRIVATE.png", { type });
}

test.each([true, false])(
  "multipart enforces count, size, declared type and actual bytes, aot %s",
  async (aot) => {
    const app = new Elysia({ aot }).post(
      "/files",
      ({ body }) => {
        expectTypeOf(body.photos).toEqualTypeOf<File[]>();
        expectTypeOf(body.cover).toEqualTypeOf<File>();
        return { count: body.photos.length, size: body.cover.size };
      },
      formBody(
        t.Object({
          cover: t.File({ type: "image/png", minSize: 8, maxSize: "1k" }),
          photos: t.Files({ type: ["image/png"], minItems: 1, maxItems: 2, maxSize: 100 }),
          extra: t.Optional(t.File({ type: "image/*" })),
        }),
        ["cover", "photos"],
      ),
    );
    async function send(cover: File | undefined, photos: File[], extra?: File) {
      const data = new FormData();
      if (cover) data.append("cover", cover);
      for (const photo of photos) data.append("photos", photo);
      if (extra) data.append("extra", extra);
      const res = await app.handle(
        new Request("http://localhost/files", { method: "POST", body: data }),
      );
      return [res.status, await res.json()];
    }
    expect(await send(upload(), [upload()])).toEqual([200, { count: 1, size: png.length }]);
    expect(await send(upload(), [upload(), upload()], upload())).toEqual([
      200,
      { count: 2, size: png.length },
    ]);
    function failure(field: string, code: string) {
      return [422, { code: "INVALID_FORM", issues: [{ path: field ? [field] : [], code }] }];
    }
    expect(await send(undefined, [upload()])).toEqual(failure("cover", "invalid_type"));
    expect(await send(upload(), [])).toEqual(failure("photos", "invalid_type"));
    expect(await send(upload("x"), [upload()])).toEqual(failure("cover", "too_small"));
    expect(await send(upload("x".repeat(1025)), [upload()])).toEqual(failure("cover", "too_big"));
    expect(await send(upload(), [upload(), upload(), upload()])).toEqual(
      failure("photos", "too_big"),
    );
    expect(await send(upload(), [upload(), upload("x".repeat(101))])).toEqual(
      failure("photos", "too_big"),
    );
    expect(await send(upload(png, "text/plain"), [upload()])).toEqual(
      failure("cover", "invalid_format"),
    );
    expect(await send(upload("PRIVATE bytes"), [upload()])).toEqual(
      failure("cover", "invalid_format"),
    );
    expect(await send(upload(), [upload(), upload("PRIVATE bytes")])).toEqual(
      failure("photos", "invalid_format"),
    );
    expect(await send(upload(), [upload()], upload("PRIVATE bytes"))).toEqual(
      failure("", "invalid_format"),
    );
  },
);

const contact = t.Union([
  t.Object({ kind: t.Literal("phone"), phone: t.String({ minLength: 7 }) }),
  t.Object({ kind: t.Literal("email"), email: t.String({ minLength: 7 }) }),
]);
const contacts = t.Object({ people: t.Array(t.Object({ contact })) });
const shared = z.object({
  people: z.array(
    z.object({
      contact: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("phone"), phone: z.string().min(7) }),
        z.object({ kind: z.literal("email"), email: z.string().min(7) }),
      ]),
    }),
  ),
});
type Input = z.input<typeof shared>;

test("nested unions project only the discriminated branch and keep unknown tags private", async () => {
  const fields = [
    ["people", Number, "contact", "phone"],
    ["people", Number, "contact", "email"],
  ] as const;
  const app = new Elysia()
    .post("/type", () => 1, formBody(contacts, fields))
    .post("/standard", () => 1, formBody(shared, fields));
  const body = {
    people: [
      { contact: { kind: "phone", phone: "123" } },
      { contact: { kind: "email", email: "a" } },
      { contact: { kind: "PRIVATE" } },
    ],
  };
  const issues = [
    { path: ["people", 0, "contact", "phone"], code: "too_small" },
    { path: ["people", 1, "contact", "email"], code: "too_small" },
    { path: [], code: "invalid" },
  ];
  for (const path of ["type", "standard"]) {
    const res = await app.handle(
      new Request("http://localhost/" + path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ code: "INVALID_FORM", issues });
  }
  expect(validateTypeBox(contacts, body).issues?.slice(0, 2)).toMatchObject(issues.slice(0, 2));
});

test("localized messages and typed application codes trust local copy and concrete paths", () => {
  const pl = {
    invalid_format: "Błędny format",
    invalid: "Błąd",
    request_failed: "Spróbuj ponownie",
  } satisfies FormDictionary;
  const mapping = {
    PHONE_INVALID: { field: ["people", 0, "contact", "phone"], code: "invalid_format" },
    SAVE_FAILED: { field: [], code: "invalid" },
  } satisfies FormIssueMap<Input, "PHONE_INVALID" | "SAVE_FAILED">;
  const issues = mapFormIssues<Input, keyof typeof mapping>(
    [{ code: "PHONE_INVALID" }, { code: "SAVE_FAILED" }],
    mapping,
  );
  expect(getFieldMessages(issues, ["people", 0, "contact", "phone"], formMessages(pl))).toEqual([
    "Błędny format",
  ]);
  expect(getFormMessages(issues, formMessages(pl))).toEqual(["Błąd"]);
  expect(getFormMessages(parseFormError(Error("PRIVATE")), formMessages(pl))).toEqual([
    "Spróbuj ponownie",
  ]);
  expect(getFormMessages(issues, formMessages({}))).toEqual(["Check this value."]);
});

export function invalidTypes() {
  // @ts-expect-error Unknown parameter.
  formParams(paramsSchema, ["name"]);
  // @ts-expect-error Unknown query field.
  formQuery(querySchema, ["id"]);
  // @ts-expect-error Not declared on either branch.
  formBody(shared, [["people", Number, "contact", "secret"]]);
  mapFormIssues<Input, "BAD">([{ code: "BAD" }], {
    // @ts-expect-error Unknown nested field.
    BAD: { field: ["people", 0, "contact", "name"], code: "invalid" },
  });
  // @ts-expect-error Unknown message code.
  formMessages({ bad_type: "invalid" });
}

test("byte checks follow the selected union branch, including nested array paths", async () => {
  const schema = t.Object({
    items: t.Array(
      t.Union([
        t.Object({ kind: t.Literal("text"), text: t.String() }),
        t.Object({ kind: t.Literal("image"), photo: t.File({ type: "image/png" }) }),
      ]),
    ),
  });
  const { body } = formBody(schema, [["items", Number, "photo"]]);
  const items = [
    { kind: "text", text: "ok" },
    { kind: "image", photo: upload("PRIVATE") },
  ];
  await expect(body["~standard"].validate({ items })).rejects.toMatchObject({
    formSource: "body",
    code: 422,
    response: {
      code: "INVALID_FORM",
      issues: [{ path: ["items", 1, "photo"], code: "invalid_format" }],
    },
  });
});

test.each([true, false])(
  "decoded numeric constraints produce safe 422s for query and params, aot %s",
  async (aot) => {
    const page = t.Object({ page: t.Numeric({ minimum: 1, error: "PRIVATE" }) });
    const app = new Elysia({ aot })
      .get("/search", () => 1, formQuery(page, ["page"]))
      .get("/page/:page", () => 1, formParams(page, ["page"]))
      .get("/hidden", () => 1, formQuery(page, []));
    for (const path of ["/search?page=0&value=PRIVATE", "/page/-123456", "/hidden?page=-123456"]) {
      const res = await app.handle(new Request("http://localhost" + path));
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({
        code: "INVALID_FORM",
        issues: [{ path: path.startsWith("/hidden") ? [] : ["page"], code: "too_small" }],
      });
    }
  },
);
