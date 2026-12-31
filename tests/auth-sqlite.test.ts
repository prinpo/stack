import { spawnSync } from "node:child_process";
import { expect, test } from "vite-plus/test";

test("SQLite supports signup, sessions, OTP, magic links, and authorized organization slugs", () => {
  const result = spawnSync(
    "bun",
    [
      "--no-env-file",
      "--eval",
      `
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SQL } from "bun";
import { drizzle } from "@prinpo/stack/database/bun-sql/sqlite";
import { betterAuth, createAuthHelpers } from "@prinpo/stack/auth";
import { drizzleAdapter } from "@prinpo/stack/auth/adapters/drizzle";
import { createEmail, mailbox } from "@prinpo/stack/email";
import { createAuthOptions } from "./examples/fullstack/src/server/auth/config";
import { notifyExportReady } from "./examples/fullstack/src/server/email";
import { Elysia, ElysiaCustomStatusResponse } from "elysia";
import * as schema from "./examples/fullstack/src/server/database/auth.generated";
const client = new SQL("sqlite://:memory:");
try {
  async function migrate(name) {
    const migration = readFileSync("./examples/fullstack/migrations/" + name + "/migration.sql", "utf8");
    for (const statement of migration.split("--> statement-breakpoint")) if (statement.trim()) await client.unsafe(statement);
  }
  await migrate("20261112082425_auth");
  const db = drizzle({ client, relations: schema.authRelations });
  const inbox = mailbox();
  const email = createEmail({ adapter: inbox, from: "app@example.test" });
  const baseURL = "http://localhost";
  const auth = betterAuth({ ...createAuthOptions({ email, baseURL }), baseURL, secret: "a-test-secret-at-least-thirty-two-characters", database: drizzleAdapter(db, { provider: "sqlite", schema }) });
  const signed = await auth.api.signUpEmail({ body: { name: "Ada", email: "ada@example.com", password: "correct-horse-battery" }, asResponse: true });
  assert.equal(signed.status, 200, await signed.clone().text());
  const headers = new Headers({ cookie: signed.headers.getSetCookie().map(value => value.split(";")[0]).join("; ") });
  const helpers = createAuthHelpers(auth);
  const app = new Elysia().use(helpers.elysia()).get("/private", ({ user }) => user.email, { auth: true });
  assert.equal(await (await app.handle(new Request("http://localhost/private", { headers }))).text(), "ada@example.com");
  await auth.api.createOrganization({ headers, body: { name: "Research", slug: "research" } });
  // Upgrade a populated database. The table rebuild must preserve the owner's membership.
  await migrate("20261231032251_organization-slug-unique");
  await assert.rejects(async () => client.unsafe("INSERT INTO organization (id, name, slug, created_at) VALUES ('duplicate', 'Duplicate', 'research', 1)"), /UNIQUE constraint failed/);
  const org = await helpers.requireOrganization(new Request("http://localhost", { headers }), "research");
  assert.equal(org.name, "Research");
  assert.equal((await helpers.getMembership(new Request("http://localhost", { headers }), "research")).role, "owner");
  const missing = await helpers.requireOrganization(new Request("http://localhost", { headers }), "missing");
  assert.ok(missing instanceof ElysiaCustomStatusResponse); assert.equal(missing.code, 404);
  const outsider = await auth.api.signUpEmail({ body: { name: "Other", email: "other@example.com", password: "correct-horse-battery" }, asResponse: true });
  const otherHeaders = new Headers({ cookie: outsider.headers.getSetCookie().map(value => value.split(";")[0]).join("; ") });
  assert.equal((await helpers.requireOrganization(new Request("http://localhost", { headers: otherHeaders }), "research")).code, 404);
  await auth.api.sendVerificationOTP({ body: { email: "otp@example.com", type: "sign-in" } });
  const otp = inbox.messages.at(-1).text;
  assert.equal(inbox.messages.at(-1).to[0].email, "otp@example.com");
  assert.equal((await auth.api.signInEmailOTP({ body: { email: "otp@example.com", otp } })).user.email, "otp@example.com");
  await auth.api.signInMagicLink({ headers: new Headers(), body: { email: "magic@example.com" } });
  const link = inbox.messages.at(-1).text;
  assert.equal(inbox.messages.at(-1).to[0].email, "magic@example.com");
  assert.ok(link.includes("/magic-link/verify?"));
  const verified = await auth.handler(new Request(link)); assert.ok(verified.headers.get("set-cookie"));
  await notifyExportReady(email, "ada@example.com", new URL("/exports/1", baseURL));
  assert.equal(inbox.messages.at(-1).subject, "Your export is ready");
  assert.ok(inbox.messages.at(-1).text.includes("http://localhost/exports/1"));
  console.log("SQLite auth passed");
} finally { await client.close(); }
`,
    ],
    {
      env: { ...process.env, NODE_ENV: "development", BETTER_AUTH_TELEMETRY: "0" },
      encoding: "utf8",
      timeout: 20_000,
    },
  );
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(result.stdout).toContain("SQLite auth passed");
});
