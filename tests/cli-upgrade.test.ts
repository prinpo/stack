import { spawnSync } from "node:child_process";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { afterEach, expect, test } from "vite-plus/test";

import { dependencies, version } from "../package.json";
import toolchain from "../src/cli/init/toolchain.json";
import { createTestDirectory } from "./test-utils/directory";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function project(files: Record<string, string>) {
  const root = await createTestDirectory("upgrade");
  roots.push(root);
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), text);
  }
  return root;
}

function run(cwd: string, ...args: string[]) {
  return spawnSync("bun", ["--no-env-file", resolve("src/cli/main.ts"), ...args], {
    cwd,
    encoding: "utf8",
    timeout: 20_000,
    env: {
      ...process.env,
      NO_COLOR: "1",
      VARLOCK_TELEMETRY_DISABLED: "1",
      NODE_ENV: "development",
    },
  });
}

async function snapshot(cwd: string) {
  const entries = await readdir(cwd, { recursive: true, withFileTypes: true });
  return Promise.all(
    entries
      .sort((a, b) => join(a.parentPath, a.name).localeCompare(join(b.parentPath, b.name)))
      .map(async (entry) => {
        const file = join(entry.parentPath, entry.name);
        return [file, entry.isFile() && (await readFile(file, "utf8"))];
      }),
  );
}

const stack = { "@prinpo/stack": version };
const args = ["upgrade", "--check", "--json"];

test("upgrade separates actionable conflicts from rollout guidance and never runs scripts or rewrites files", async () => {
  const root = await project({
    "package.json": JSON.stringify({
      packageManager: "bun@1.4.4",
      dependencies: {
        ...stack,
        "better-auth": "1.0.0",
        bullmq: "https://user:secret-token@example.test/pkg",
      },
      devDependencies: { "vite-plus": "1.0.0", "example-server": "1.0.0" },
      scripts: {
        dev: "touch ran-dev",
        build: "touch ran-build",
        postinstall: "touch ran-postinstall",
      },
    }),
    "src/server/index.ts":
      'const runtime = "example-server"; await import(runtime); import { createAuthEndpoint } from "better-auth/api"; import "@prinpo/stack/removed"; throw new Error("secret-token");',
    "src/env-gen/server.ts": 'import { ENV } from "varlock/env";',
    "env/server/.env.schema":
      "# @generateTsTypes(path=../../old/env.ts)\n# ---\nAPP_ORIGIN=https://secret-token.example\n",
    "auth.dev.ts": 'throw new Error("secret-token")',
    "dist/manifest.json": '{"version":2}',
    "stack.config.ts": 'console.error("secret-token"); export default {}',
  });
  const before = await snapshot(root);
  const result = run(root, ...args);
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toBe("");
  expect(result.stdout).not.toContain("secret-token");
  const { ok, issues, review } = JSON.parse(result.stdout);
  expect(ok).toBe(false);
  for (const signal of [
    toolchain.bun,
    toolchain.vite,
    toolchain["vite-plus"],
    dependencies["better-auth"],
    "APP_ORIGIN",
    "src/env-gen/",
    "varlock/env",
    "unsupported Stack import",
    "dist/manifest.json",
  ])
    expect(JSON.stringify(issues)).toContain(signal);
  for (const signal of [
    "@prinpo/stack/auth/api",
    "auth.dev.ts",
    "example-server",
    "stack verify --standalone",
  ])
    expect(JSON.stringify(review)).toContain(signal);
  expect(await snapshot(root)).toEqual(before);
});

test("compatible catalogs, public imports, type-only references and external migrations pass", async () => {
  const root = await project({
    "package.json": JSON.stringify({
      workspaces: {
        packages: ["apps/*"],
        catalog: { ...stack, vite: toolchain.vite },
        catalogs: { auth: { "better-auth": "^1.7.0" } },
      },
      overrides: { vite: "catalog:" },
    }),
    "apps/api/package.json": JSON.stringify({
      dependencies: { "@prinpo/stack": "catalog:", "better-auth": "catalog:auth" },
      devDependencies: { "vite-plus": toolchain["vite-plus"], vite: "catalog:", types: "0.1.0" },
    }),
    "apps/api/src/server/index.ts":
      'import type { T } from "types"; import "@prinpo/stack/database/sqlite-core"; // import "varlock/env"',
    "apps/api/env/server/.env.schema":
      "# @generateTsTypes(path=../../src/env-gen/server.ts, exposeEnv=local)\n# ---\n# APP_ORIGIN=\n",
    "apps/api/stack.config.ts": 'export default {database:"external"}',
    "apps/api/drizzle.config.ts": 'throw new Error("external config executed")',
  });
  const cwd = join(root, "apps/api");
  const result = run(cwd, ...args);
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    ok: true,
    issues: [],
    database: { ownership: "external" },
  });
  expect(result.stdout).toContain("external migration");
  expect(result.stdout).not.toContain("devDependencies");
  expect(run(cwd, "upgrade", "--check").stdout).toContain("No blocking issues");
  for (const flags of [[], ["--json"], ["--check", "--apply"]])
    expect(run(cwd, "upgrade", ...flags).status).toBe(1);
});

test("upgrade checks generated Auth and SQL snapshots offline without creating migrations", async () => {
  const cwd = await project({
    "package.json": JSON.stringify({ dependencies: stack }),
    "src/server/index.ts": "",
    "src/server/auth/config.ts":
      'import { drizzleAdapter } from "@prinpo/stack/auth/adapters/drizzle"; export const authOptions = { database: drizzleAdapter({}, { provider: "sqlite" }) };',
    "src/server/database/auth.generated.ts": "// stale",
    "drizzle.config.ts":
      'export default {dialect:"sqlite", schema:"./src/server/schema.ts", out:"./migrations"}',
    "src/server/schema.ts":
      'import {sqliteTable, integer} from "@prinpo/stack/database/sqlite-core"; export const users = sqliteTable("users", {id:integer().primaryKey()});',
  });
  const before = await snapshot(cwd);
  const result = run(cwd, ...args);
  expect(result.status, result.stdout + result.stderr).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({
    auth: "stale",
    database: { ownership: "managed", sql: "drift" },
  });
  expect(result.stdout).toContain("stack auth generate");
  expect(result.stdout).toContain("stack db generate");
  expect(result.stdout).toContain("before dev.pre");
  expect(await snapshot(cwd)).toEqual(before);
});

test("upgrade never forwards arbitrary Doctor exceptions", async () => {
  const cwd = await project({
    "package.json": JSON.stringify({ dependencies: stack }),
    "stack.config.ts": 'throw new Error("secret-token")',
  });
  const result = run(cwd, ...args);
  expect(result.status).toBe(1);
  expect(result.stdout + result.stderr).not.toContain("secret-token");
  expect(JSON.parse(result.stdout).issues[0].message).toContain("stack doctor --deep");
});

test("Doctor and workspace inspection agree on independently declared Stack versions", async () => {
  const root = await project({
    "package.json": JSON.stringify({
      workspaces: ["apps/*", "packages/*"],
      catalog: { "better-auth": "1.0.0" },
      overrides: { "drizzle-orm": "0.40.0" },
      devDependencies: { "@better-auth/drizzle-adapter": "0.2.0" },
    }),
    "apps/api/package.json": JSON.stringify({
      name: "api",
      dependencies: { ...stack, "better-auth": "catalog:", shared: "workspace:*" },
      peerDependencies: { elysia: "^1.0.0" },
      optionalDependencies: { bullmq: "5.1.0" },
    }),
    "apps/api/bunfig.toml": "env = false",
    "apps/api/src/server/index.ts": "",
    "packages/shared/package.json": JSON.stringify({
      name: "shared",
      devDependencies: { "better-auth": "1.0.0" },
    }),
    "packages/unrelated/package.json": JSON.stringify({
      name: "unrelated",
      dependencies: { elysia: "0.1.0" },
    }),
  });
  const api = join(root, "apps/api");
  const direct = run(api, "doctor", "--json");
  expect(direct.status).toBe(1);
  const { dependencyIssues } = JSON.parse(direct.stdout);
  expect(dependencyIssues).toHaveLength(3);
  const workspace = run(root, "doctor", "--workspace", "--json");
  expect(workspace.status).toBe(1);
  const { applications, issues, starterIssues } = JSON.parse(workspace.stdout);
  const local = applications[0].dependencyIssues;
  expect(local).toHaveLength(3);
  for (const name of ["better-auth", "drizzle-orm", "bullmq"] as const) {
    const message = local.find((issue: string) =>
      issue.includes(`expected ${name} compatible with ${dependencies[name]}`),
    );
    expect(message).toBeDefined();
    expect(dependencyIssues).toContainEqual(expect.stringContaining(message));
  }
  expect(issues).toContainEqual(
    expect.stringContaining("workspace root: expected @better-auth/drizzle-adapter"),
  );
  expect(issues).toContainEqual(expect.stringContaining("shared: expected better-auth"));
  expect(workspace.stdout).not.toContain("unrelated");
  expect(workspace.stdout).not.toContain("application checks failed");
  expect(starterIssues.backend).toHaveLength(1);
  expect(starterIssues.backend[0]).toContain("drizzle-orm");
  const plain = run(root, "doctor", "--workspace");
  expect(plain.stderr.match(/! better-auth\b/g)).toHaveLength(1);
  expect(plain.stderr).toContain("api, shared");
});

test("root overrides do not hide stale declarations, and local links have no comparable version", async () => {
  const root = await project({
    "package.json": JSON.stringify({
      workspaces: ["apps/*"],
      catalogs: { current: { vite: toolchain.vite, "better-auth": dependencies["better-auth"] } },
      overrides: { vite: "catalog:current", "better-auth": "catalog:current" },
    }),
    "apps/api/package.json": JSON.stringify({
      dependencies: { ...stack, "better-auth": "0.1.0", bullmq: "file:./queue.tgz" },
      devDependencies: { vite: "7.0.0", "vite-plus": toolchain["vite-plus"] },
    }),
    "apps/api/bunfig.toml": "env = false",
    "apps/api/src/server/index.ts": "",
  });
  const api = join(root, "apps/api");
  const direct = JSON.parse(run(api, "doctor", "--json").stdout);
  expect(direct.dependencyIssues).toEqual([expect.stringContaining("better-auth")]);
  const workspace = JSON.parse(run(root, "doctor", "--workspace", "--json").stdout);
  expect(workspace.starterIssues).toEqual({ frontend: [], backend: [], fullstack: [] });
  const result = run(api, ...args);
  expect(result.status).toBe(1);
  const { issues } = JSON.parse(result.stdout);
  expect(issues).toHaveLength(2);
  for (const message of workspace.applications[0].dependencyIssues)
    expect(issues).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining(message) }),
    );
});
