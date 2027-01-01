import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, expect, test } from "vite-plus/test";

import { stackCli as cli, stackRoot } from "./test-utils/directory";

const stack = "node_modules/@prinpo/stack";
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { force: true, recursive: true })));
});

async function temporary() {
  const temp = await mkdtemp(join(tmpdir(), "stack-verify-test-"));
  directories.push(temp);
  return temp;
}

async function write(root: string, files: Record<string, string>) {
  for (const [file, contents] of Object.entries(files)) {
    const path = join(root, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents);
  }
}

function run(cwd: string, args: string[], entry = cli) {
  return spawnSync("bun", ["--no-env-file", entry, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, VARLOCK_TELEMETRY_DISABLED: "1", VERIFY_AMBIENT: "secret" },
  });
}

function verify(cwd: string, ...args: string[]) {
  const result = run(cwd, ["verify", "--standalone", "--json", ...args]);
  expect(result.stdout, result.stderr).not.toBe("");
  const report = JSON.parse(result.stdout);
  expect(result.status, result.stderr).toBe(report.ok ? 0 : 1);
  return report;
}

const manifest = {
  version: 3,
  frontend: false,
  backend: true,
  worker: true,
  database: false,
  config: {
    standalone: { entries: { prepare: "ops/prepare.ts" } },
    scripts: { start: { pre: "prepare" }, worker: { pre: "setup" } },
  },
};
const files = [
  "env/server/.env.schema",
  "env/client/.env.schema",
  "dist/client/app.js",
  "dist/server/private/file.txt",
];
const workspace = "node_modules/.stack/1/node_modules/lib";

async function deployment() {
  const root = join(await temporary(), "dist/standalone");
  await write(root, {
    ".stack-inventory.json": JSON.stringify({ files, workspaces: [workspace] }),
    ...Object.fromEntries(files.map((file) => [file, ""])),
    "package.json": JSON.stringify({ scripts: { setup: "stack run prepare" } }),
    "bunfig.toml": "env = false",
    "execute.ts": 'await Bun.write("executed", "bad")',
    "dist/manifest.json": JSON.stringify(manifest),
    "dist/server/index.js": 'await import("./src/server/index.ts")',
    "dist/server/tsconfig.json": JSON.stringify({
      compilerOptions: { paths: { "@/*": ["./src/*"] } },
    }),
    "dist/server/src/server/index.ts":
      'import "bun:sqlite"; import "node:path"; import "fs"; import "@/lib"; import type { T } from "absent"; await Bun.write("executed", "bad")',
    "dist/server/src/server/worker.ts": 'require("../lib")',
    "dist/server/src/lib.ts": 'export * from "lib?instance"',
    "dist/server/ops/prepare.ts": 'await Bun.write("executed", "bad")',
    [`${workspace}/package.json`]: JSON.stringify({
      name: "lib",
      exports: "./index.ts",
      optionalDependencies: { native: "*" },
    }),
    [`${workspace}/index.ts`]: 'import "./other"; try { require("native") } catch {}',
    [`${workspace}/other.ts`]: 'import "./index"',
    [`${workspace}/fixtures/example.ts`]: 'import "absent"',
    [`${stack}/package.json`]: '{"name":"@prinpo/stack"}',
    [`${stack}/src/env/.env.schema`]: "",
    [`${stack}/src/cli/lifecycle.ts`]: "",
    [`${stack}/src/cli/worker.ts`]: "",
    [`${stack}/src/cli/run.ts`]: "",
    [`${stack}/src/cli/main.ts`]: 'await Bun.write("executed", "bad")',
  });
  await mkdir(join(root, "node_modules/.bin"));
  await symlink("../@prinpo/stack/src/cli/main.ts", join(root, "node_modules/.bin/stack"));
  await symlink(".stack/1/node_modules/lib", join(root, "node_modules/lib"));
  return root;
}

test("offline verification follows Bun aliases, builtins and workspace cycles without evaluating code or fixtures", async () => {
  const root = await deployment();
  await write(root, { "bunfig.toml": 'preload = ["./execute.ts"]' });
  expect(verify(resolve(root, "../.."))).toEqual({ ok: true, checks: ["offline"] });
  expect(existsSync(join(root, "executed"))).toBe(false);
  await write(root, {
    "bunfig.toml": "env = false",
    [`${workspace}/other.ts`]: 'await import("@scope/absent/path")',
  });
  expect(verify(root).error).toMatch(
    /other.ts.*@scope\/absent\/path.*dependencies.*lib.*devDependencies/,
  );
});

test("rejects resolution via a parent workspace, including dependencies used only by operators", async () => {
  const root = await deployment();
  await write(root, {
    "../../node_modules/dev-only/package.json": '{"main":"index.js"}',
    "../../node_modules/dev-only/index.js": "",
    "dist/server/ops/prepare.ts": 'require("dev-only")',
  });
  expect(verify(root).error).toMatch(/outside standalone.*prepare.ts.*dev-only.*devDependencies/);
});

test("requires relative, contained and non-dangling links even outside the import graph", async () => {
  const root = await deployment();
  const link = join(root, "unused");
  for (const target of [
    join(root, "package.json"),
    "..",
    "../standalone/package.json",
    "missing",
  ]) {
    await symlink(target, link);
    expect(verify(root).error).toMatch(/link.*unused/);
    await rm(link);
  }
});

test.each([
  ...files,
  "dist/server/src/server/worker.ts",
  "dist/server/ops/prepare.ts",
  `${stack}/src/env/.env.schema`,
])("detects missing %s", async (file) => {
  const root = await deployment();
  await rm(join(root, file));
  expect(verify(root).error).toContain(file);
});

test("checks hooks, migration history and an explicit migration opt-in before starting", async () => {
  const root = await deployment();
  await write(root, { "package.json": "{}" });
  expect(verify(root).error).toContain("setup");
  await write(root, { "package.json": '{"scripts":{"setup":"stack run missing"}}' });
  expect(verify(root).error).toContain("missing standalone entry");
  await write(root, {
    "package.json": '{"scripts":{"setup":"stack run prepare"}}',
    "dist/manifest.json": JSON.stringify({
      ...manifest,
      database: {
        config: "dist/database/drizzle.config.js",
        migrations: "dist/database/migrations",
      },
    }),
    "dist/database/drizzle.config.js": 'await Bun.write("executed","bad")',
    [`${stack}/node_modules/drizzle-kit/bin.cjs`]: "",
  });
  expect(verify(root).error).toMatch(/Database build artifacts/);
  await write(root, { "dist/database/migrations/initial/migration.sql": "SELECT 1;" });
  expect(verify(root, "--smoke").error).toContain("--allow-migrations");
  expect(verify(root, "--allow-migrations").error).toContain("--smoke");
  expect(existsSync(join(root, "executed"))).toBe(false);
});

test("smoke runs the relocated CLI on loopback with isolated settings, asset bytes, shutdown, worker check and operator args", async () => {
  const cwd = await temporary();
  const events = join(cwd, "events");
  await mkdir(join(cwd, "node_modules/@prinpo"), { recursive: true });
  await symlink(stackRoot, join(cwd, stack));
  await write(cwd, {
    "package.json": JSON.stringify({
      dependencies: { "@prinpo/stack": "*" },
      scripts: {
        prestart: 'echo before >> "$EVENTS"',
        poststart: 'echo after >> "$EVENTS"',
        preworker: "exit 1",
        postworker: "exit 1",
        public:
          "mkdir -p dist/client/.vite dist/client/nested/.other && echo metadata > dist/client/.vite/stack.json && echo hidden > dist/client/nested/.other/secret.js && echo asset > dist/client/check.txt",
      },
    }),
    "stack.config.ts":
      'export default { scripts: { build: { post: "public" } }, standalone: { entries: { inspect: "ops/inspect.ts" } } }',
    "smoke.json": JSON.stringify({ EVENTS: events }),
    "src/server/index.ts": `
      import { appendFileSync } from "node:fs";
      if (process.env.NODE_ENV === "development") await import("./dev-only.ts");
      if (process.env.VERIFY_AMBIENT || process.env.APP_ENV !== "test" || process.cwd().startsWith(${JSON.stringify(cwd)})) process.exit(1);
      const server = Bun.serve({ hostname: process.env.HOST, port: +process.env.PORT!,
        fetch(req) {
          const path = new URL(req.url).pathname;
          if (path === "/ready" && !req.headers.get("accept")?.includes("text/html")) return new Response(null,{status:404});
          appendFileSync(process.env.EVENTS!, path + "\\n");
          return path === "/ready" ? new Response("OK") : new Response(Bun.file("dist/client/check.txt"));
        }
      });
      process.on("SIGTERM", () => { appendFileSync(process.env.EVENTS!, "term\\n"); server.stop(); });
    `,
    "src/server/worker.ts":
      'import {appendFileSync} from "node:fs"; appendFileSync(process.env.EVENTS!, "worker " + process.env._STACK_JOBS_CHECK + "\\n");',
    "ops/inspect.ts":
      'import {appendFileSync} from "node:fs"; appendFileSync(process.env.EVENTS!, "inspect " + process.argv.slice(2).join(" "));',
  });
  const result = run(cwd, ["build", "--standalone"]);
  expect(result.status, result.stderr).toBe(0);
  expect(existsSync(events)).toBe(false);
  const target = await temporary();
  await rename(join(cwd, "dist/standalone"), target);
  for (const path of ["/.vite/stack.json", "/nested/.other/secret.js"]) {
    expect(verify(target, "--smoke", "--asset", path).error).toContain("--asset");
  }
  const smoke = run(
    target,
    [
      "verify",
      "--standalone",
      "--json",
      "--smoke",
      "--smoke-env",
      join(cwd, "smoke.json"),
      "--path",
      "/ready",
      "--command",
      "inspect",
      "--",
      "--dry-run",
    ],
    join(target, "node_modules/.bin/stack"),
  );
  expect(smoke.status, smoke.stderr + smoke.stdout).toBe(0);
  expect(JSON.parse(smoke.stdout)).toEqual({
    ok: true,
    checks: ["offline", "http", "asset", "shutdown", "worker", "command"],
  });
  expect(await readFile(events, "utf8")).toBe(
    "before\n/ready\n/check.txt\nterm\nafter\nworker 1\ninspect --dry-run",
  );
  await write(target, { "dist/server/ops/inspect.ts": 'require("broken-runtime-import")' });
  const broken = run(
    target,
    ["verify", "--standalone", "--json"],
    join(target, "node_modules/.bin/stack"),
  );
  expect(broken.status).toBe(1);
  expect(JSON.parse(broken.stdout).error).toContain("broken-runtime-import");
}, 45_000);

test("checks implicit production JSX dependencies using the packaged tsconfig", async () => {
  const root = await deployment();
  await write(root, {
    "dist/server/ops/prepare.ts": 'import "./mail.tsx"',
    "dist/server/ops/mail.tsx": "export const content = <div>Hello</div>",
  });
  expect(verify(root).error).toMatch(/mail.tsx.*react\/jsx-runtime.*devDependencies/);
  await write(root, {
    "dist/server/ops/tsconfig.json": '{"compilerOptions":{"jsxImportSource":"@local/render"}}',
  });
  expect(verify(root).error).toContain("@local/render/jsx-runtime");
  await write(root, {
    "node_modules/@local/render/package.json": '{"exports":{"./jsx-runtime":"./runtime.js"}}',
    "node_modules/@local/render/runtime.js": "",
  });
  expect(verify(root).ok).toBe(true);
});

test("supports Bun-only import assertions while skipping development-only branches", async () => {
  const root = await deployment();
  await write(root, {
    "dist/server/ops/prepare.ts":
      'import data from "./test.json" assert {type:"json"}; if (process.env.NODE_ENV === "development") await import("./unshipped.ts"); console.log(data);',
    "dist/server/ops/test.json": "{}",
  });
  expect(verify(root).ok).toBe(true);
  await rm(join(root, "dist/server/ops/test.json"));
  expect(verify(root).error).toContain("test.json");
});

test("offline production transforms never execute application macros", async () => {
  const root = await deployment();
  await write(root, {
    "dist/server/ops/prepare.ts": 'import "./mail.tsx"',
    "dist/server/ops/mail.tsx":
      'import render from "./macro" with {type:"macro"}; export const content = <div>{render()}</div>',
    "dist/server/ops/macro.ts":
      'import {writeFileSync} from "node:fs"; export default () => { writeFileSync("executed", "bad"); return "value" }',
  });
  expect(verify(root).error).toContain("mail.tsx");
  expect(existsSync(join(root, "executed"))).toBe(false);
});
