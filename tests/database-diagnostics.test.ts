import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { afterEach, expect, test } from "vite-plus/test";

import { createTestDirectory } from "./test-utils/directory";

const cli = resolve("src/cli/main.ts");
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function fixture(files: Record<string, string>) {
  const cwd = await createTestDirectory("db-diagnostics");
  roots.push(cwd);
  async function write(path: string, value: string) {
    await mkdir(dirname(join(cwd, path)), { recursive: true });
    await writeFile(join(cwd, path), value);
  }
  await write("src/server/index.ts", "");
  for (const [path, value] of Object.entries(files)) await write(path, value);
  function bun(...args: string[]) {
    const env = { ...process.env, NO_COLOR: "1", NODE_ENV: "development", APP_ENV: "development" };
    for (const key of Object.keys(env))
      if (/^(?:_+VARLOCK|_STACK_DATABASE|DATABASE_URL$)/.test(key))
        Reflect.deleteProperty(env, key);
    return spawnSync("bun", ["--no-env-file", ...args], {
      cwd,
      env,
      encoding: "utf8",
      timeout: 20000,
    });
  }
  function run(...args: string[]) {
    return bun(cli, ...args);
  }
  function migrationTree() {
    const root = join(cwd, "migrations");
    if (!existsSync(root)) return null;
    return readdirSync(root, { recursive: true, encoding: "utf8" })
      .sort()
      .map((path) => {
        const file = join(root, path);
        return { path, contents: lstatSync(file).isDirectory() ? null : readFileSync(file) };
      });
  }
  function readOnly(...args: string[]) {
    const before = migrationTree();
    const result = run(...args);
    expect(migrationTree(), args.join(" ")).toEqual(before);
    return result;
  }
  function json(status: number, ...args: string[]) {
    const result = readOnly(...args, "--json");
    expect(result.status, result.stdout + result.stderr).toBe(status);
    expect(result.stdout + result.stderr).not.toContain("private-marker");
    return JSON.parse(result.stdout);
  }
  return { cwd, write, run, readOnly, json, bun };
}

const schema = `import { sqliteTable, integer, text } from "@prinpo/stack/database/sqlite-core";
export const notes = sqliteTable("notes", { id: integer().primaryKey(),body: text().notNull() });`;
const config = `import { defineConfig } from "@prinpo/stack/database";
import { ENV } from "@prinpo/stack/env";
export default defineConfig({ dialect:"sqlite",schema:"./schema.ts",dbCredentials:{url:ENV.DATABASE_URL},migrations:{table:"custom_migrations"} });`;
const files = {
  "schema.ts": schema,
  "drizzle.config.ts": config,
  "env/server/.env.schema":
    "# @redact=false @preventLeaks=false\n# ---\n# @dynamic @required\nDATABASE_URL=exec(`exit 97`)\n",
  "env/server/.env.staging": "DATABASE_URL=sqlite://private-marker/data.sqlite\n",
};

test("offline generation checks fail closed on additions, rebuilds, drops, ambiguous renames and errors", async () => {
  const { cwd, write, run, readOnly, json } = await fixture(files);
  const check = (status = 1) => json(status, "db", "generate", "--check");
  expect(check()).toMatchObject({ status: "drift", changes: ["create_table"], destructive: false });
  expect(existsSync(join(cwd, "migrations"))).toBe(false);
  expect(run("db", "generate", "--name", "initial").status).toBe(0);
  expect(check(0)).toMatchObject({ status: "no_changes", ready: true });
  expect(json(0, "doctor", "--deep").database).toMatchObject({
    ownership: "managed",
    dev: "migrate",
    schemaCheck: { status: "no_changes" },
  });
  await write("schema.ts", schema.replace(".notNull()", ""));
  expect(check()).toMatchObject({
    status: "drift",
    changes: ["recreate_table"],
    rebuild: true,
    destructive: true,
  });
  expect(readOnly("db", "generate", "--check").stdout).toContain("rebuild");
  expect(json(0, "doctor").database.schemaCheck).toBeUndefined();
  expect(json(1, "doctor", "--deep").database).toMatchObject({
    ready: false,
    schemaCheck: { rebuild: true },
  });
  await write("schema.ts", schema.replace(",body: text().notNull()", ""));
  expect(check()).toMatchObject({ destructive: true, changes: ["drop_column"] });
  await write("schema.ts", schema.replace("body:", "message:"));
  expect(check()).toMatchObject({ ready: false, status: "missing_hints" });
  const native = readOnly(
    "db",
    "check",
    "--schema",
    "schema.ts",
    "--dialect",
    "sqlite",
    "--output",
    "json",
  );
  expect(native.status, native.stderr).toBe(0);
  expect(JSON.parse(native.stdout)).toMatchObject({ status: "ok" });
  await write("schema.ts", 'throw new Error("private-marker");');
  expect(check()).toMatchObject({ ready: false, status: "error" });
  expect(readOnly("db", "generate", "--check", "--custom").status).toBe(1);
  expect(existsSync(join(cwd, "private-marker"))).toBe(false);
  await write("schema.ts", schema);
  const [folder] = await readdir(join(cwd, "migrations"));
  await rm(join(cwd, "migrations", folder, "migration.sql"));
  expect(check()).toMatchObject({
    status: "error",
    reason: expect.stringContaining("migration.sql"),
  });
}, 30000);

test("offline PostgreSQL checks flag type narrowing, changed array dimensions and recreated columns", async () => {
  const declaration = (
    column: string,
  ) => `import {pgTable,integer,text,varchar} from "@prinpo/stack/database/pg-core";
    export const notes = pgTable("notes", {id:integer().primaryKey(),body:${column}});`;
  const { write, run, json } = await fixture({
    "drizzle.config.ts":
      'export default { dialect:"postgresql",out:"./migrations",schema:"./schema.ts" };',
    "schema.ts": declaration("text()"),
  });
  const result = run("db", "generate", "--name", "initial");
  expect(result.status, result.stdout + result.stderr).toBe(0);
  for (const [column, operation] of [
    ["varchar({length:10})", "alter_column"],
    ["text().array()", "alter_column"],
    ['text().generatedAlwaysAs("1")', "recreate_column"],
  ]) {
    await write("schema.ts", declaration(column));
    expect(json(1, "db", "generate", "--check")).toMatchObject({
      status: "drift",
      changes: [operation],
      destructive: true,
    });
  }
}, 30000);

test("Doctor requires explicit auth config paths even if a generated schema is present", async () => {
  const { json } = await fixture({ "src/server/database/auth.generated.ts": "export {};" });
  expect(json(0, "doctor").auth).toMatchObject({ enabled: false, ready: true });
  for (const flags of [[], ["--deep"]]) {
    expect(json(1, "doctor", ...flags, "--auth-config", "missing.ts").auth).toMatchObject({
      schemaPresent: true,
      ready: false,
      freshness: "missing",
      reason: expect.stringContaining("missing.ts"),
    });
  }
});

test("deep doctor checks auth freshness independently of external SQL ownership", async () => {
  const { cwd, write, run, json } = await fixture({
    "stack.config.ts": 'export default {database:"external"};',
    "drizzle.config.ts": 'throw new Error("private-marker");',
    "auth.ts":
      'import {drizzleAdapter} from "@prinpo/stack/auth/adapters/drizzle"; export const authOptions = { database: drizzleAdapter({}, { provider: "sqlite" }) };',
  });
  const path = "generated/auth.ts";
  const doctor = ["doctor", "--auth-config", "auth.ts", "--auth-schema", path];
  const options = ["--config", "auth.ts", "--output", path];
  expect(json(1, ...doctor, "--deep").auth).toMatchObject({
    schemaPresent: false,
    freshness: "missing",
  });
  expect(run("auth", "check", ...options).status).toBe(1);
  expect(existsSync(join(cwd, "generated"))).toBe(false);
  const generated = run("auth", "generate", ...options);
  expect(generated.status, generated.stderr).toBe(0);
  expect(generated.stdout).toContain("external");
  expect(generated.stdout).not.toContain("stack db generate");
  const current = json(0, ...doctor, "--deep");
  expect(current.database).toMatchObject({
    ownership: "external",
    dev: "external",
    configured: true,
    enabled: false,
  });
  expect(current.database.schemaCheck).toBeUndefined();
  expect(current.auth).toMatchObject({ schemaPresent: true, freshness: "current", ready: true });
  await write(path, "export {};");
  expect(json(0, ...doctor).auth).toMatchObject({
    schemaPresent: true,
    freshness: "not_checked",
    ready: true,
  });
  const stale = json(1, ...doctor, "--deep");
  expect(stale.auth).toMatchObject({ schemaPresent: true, freshness: "stale", ready: false });
  expect(stale.auth.reason).not.toContain("stack db generate");
  const check = run("auth", "check", ...options);
  expect(check.status).toBe(1);
  expect(check.stderr).toContain("external");
  expect(check.stderr).not.toContain("stack db generate");
  await write("auth.ts", 'throw new Error("private-marker");');
  expect(json(1, ...doctor, "--deep").auth.freshness).toBe("error");
  expect(await readFile(join(cwd, path), "utf8")).toBe("export {};");
}, 30000);

test("read-only SQLite status distinguishes an existing untracked database, applied and pending SQL", async () => {
  const { cwd, write, run, json, bun } = await fixture(files);
  await mkdir(join(cwd, "private-marker"));
  const file = join(cwd, "private-marker/data.sqlite");
  const status = (exit = 0) => json(exit, "db", "status", "--env", "staging");
  expect(run("db", "generate", "--name", "initial").status).toBe(0);
  const [first] = await readdir(join(cwd, "migrations"));
  expect(status(1).error).toContain("read");
  expect(existsSync(file)).toBe(false);
  const create = bun(
    "-e",
    'import {Database} from "bun:sqlite"; const db = new Database("private-marker/data.sqlite"); db.run("CREATE TABLE legacy (id integer)"); db.close();',
  );
  expect(create.status, create.stderr).toBe(0);
  const before = await readFile(file);
  expect(status()).toMatchObject({
    target: "data.sqlite",
    dialect: "sqlite",
    local: [first],
    applied: [],
    pending: [first],
    history: "missing",
    missingHistory: true,
    guidance: expect.stringContaining("baseline"),
  });
  expect(await readFile(file)).toEqual(before);
  expect(run("db", "migrate", "--env", "staging").status).toBe(0);
  expect(status()).toMatchObject({
    applied: [first],
    pending: [],
    history: "present",
    missingHistory: false,
    modified: [],
  });
  await write("schema.ts", schema.replace("body:", "extra: text(),body:"));
  expect(run("db", "generate", "--name", "second").status).toBe(0);
  const second = (await readdir(join(cwd, "migrations"))).find((name) => name !== first);
  const migrated = await readFile(file);
  expect(status()).toMatchObject({ applied: [first], pending: [second] });
  await write(`migrations/${first}/migration.sql`, "-- modified");
  expect(status().modified).toEqual([first]);
  await rm(join(cwd, "migrations", first), { recursive: true });
  expect(status().missingLocal).toEqual([first]);
  expect(await readFile(file)).toEqual(migrated);
  const legacy = bun(
    "-e",
    'import {Database} from "bun:sqlite"; const db = new Database("private-marker/data.sqlite"); db.run("ALTER TABLE custom_migrations DROP COLUMN name"); db.close();',
  );
  expect(legacy.status, legacy.stderr).toBe(0);
  await write(
    "drizzle.config.ts",
    config + '\nprocess.on("exit",()=>console.log(JSON.stringify({token:"private-marker"})));',
  );
  expect(status()).toMatchObject({ history: "legacy", unnamed: 1, pending: null });
  await write(
    "drizzle.config.ts",
    'console.log("private-marker"); throw new Error("private-marker");',
  );
  expect(status(1).error).toBeTruthy();
}, 30000);

test("native JSON retains constraints, SQL defaults and index details for offline upgrade review", async () => {
  const declaration = (
    indexed: boolean,
  ) => `import { sqliteTable, index, text } from "@prinpo/stack/database/sqlite-core";
    export const organization = sqliteTable("organization", {
      slug: text().notNull().unique().default("new;value"),
    }${indexed ? ', table => [index("slug_idx").on(table.slug)]' : ""});`;
  const { write, run, readOnly } = await fixture({ ...files, "schema.ts": declaration(true) });
  function native(...args: string[]) {
    const result = readOnly("db", ...args, "--output", "json");
    expect(result.status, result.stdout + result.stderr).toBe(0);
    return JSON.parse(result.stdout);
  }

  const before = native("export");
  expect(before).toMatchObject({
    status: "ok",
    dialect: "sqlite",
    warnings: [],
    statements: [
      expect.stringMatching(/slug.*new;value.*UNIQUE/),
      expect.stringContaining("slug_idx"),
    ],
  });
  expect(run("db", "generate", "--name", "initial").status).toBe(0);
  await write("schema.ts", declaration(false));
  expect(native("export").statements).toEqual([before.statements[0]]);
  expect(native("generate", "--explain")).toMatchObject({
    status: "ok",
    dialect: "sqlite",
    statements: [
      {
        type: "drop_index",
        index: {
          table: "organization",
          name: "slug_idx",
          isUnique: false,
          columns: [{ value: "slug" }],
        },
      },
    ],
  });
});
