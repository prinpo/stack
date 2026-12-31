import { createEmail, smtp } from "@prinpo/stack/email";
import { formBody } from "@prinpo/stack/forms/elysia";
import { z } from "@prinpo/stack/forms/zod";
import { Elysia } from "@prinpo/stack/server";
import assert from "node:assert/strict";

const client = createEmail({
  from: "app@example.test",
  adapter: smtp({
    host: "127.0.0.1",
    port: Number(process.env.SMTP_PORT),
    requireTLS: false,
  }),
});
const input = z.object({ text: z.string().trim().min(1) });
const app = new Elysia().post(
  "/mail",
  ({ body }) =>
    client.send({
      to: "test@example.test",
      subject: "Packed form",
      text: body.text,
    }),
  formBody(input, ["text"]),
);
const submit = (text: string) =>
  app.handle(
    new Request("http://localhost/mail", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
    }),
  );
const invalid = await submit(" ");
assert.equal(invalid.status, 422);
assert.deepEqual(await invalid.json(), {
  code: "INVALID_FORM",
  issues: [{ path: ["text"], code: "too_small" }],
});
assert.equal((await submit("  Delivered  ")).status, 200);
