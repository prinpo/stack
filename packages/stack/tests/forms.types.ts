import { type Treaty, treaty } from "@prinpo/stack/client";
import { type FormErrorBody, type StandardSchemaV1 } from "@prinpo/stack/forms";
import { formBody } from "@prinpo/stack/forms/elysia";
import { z } from "@prinpo/stack/forms/zod";
import { Elysia, status, t } from "@prinpo/stack/server";
import { expectTypeOf } from "vite-plus/test";

const schema = z.object({ items: z.array(z.object({ name: z.string() })) });
const options = formBody(schema, [["items", Number, "name"]]);
const app = new Elysia().post(
  "/items",
  ({ body }) => (body.items.length ? body : status(409, "empty")),
  options,
);
const api = treaty(app);

export function formContractTypes() {
  type Failure = Treaty.Error<typeof api.items.post>;
  expectTypeOf<Extract<Failure, { status: 422 }>["value"]>().toEqualTypeOf<FormErrorBody>();
  expectTypeOf<Extract<Failure, { status: 409 }>["value"]>().toEqualTypeOf<"empty">();
  expectTypeOf<Treaty.Data<typeof api.items.post>>().toEqualTypeOf<
    StandardSchemaV1.InferOutput<typeof schema>
  >();
  const contact = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("person"), name: z.string() }),
    z.object({ kind: z.literal("mail"), email: z.string() }),
  ]);
  formBody(contact, ["name", ["email"]]);
  // @ts-expect-error Unknown on every union branch.
  formBody(contact, ["phone"]);
  // @ts-expect-error The native route body remains required.
  void api.items.post({ items: [{ name: 42 }] });
  // @ts-expect-error Only public input keys are valid.
  formBody(schema, ["private"]);
  // @ts-expect-error Array entries have a name, not a title.
  formBody(schema, [["items", Number, "title"]]);
  // @ts-expect-error TypeBox paths are checked too.
  formBody(t.Object({ name: t.String() }), ["missing"]);
}
