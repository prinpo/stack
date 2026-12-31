import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";

import { parseStackConfig } from "../src/config/schema";
import { createTestDirectory } from "./test-utils/directory";

async function project(files: Record<string, string>) {
  const cwd = await createTestDirectory("runtime-entries");
  onTestFinished(() => rm(cwd, { force: true, recursive: true }));
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(cwd, file)), { recursive: true });
    await writeFile(join(cwd, file), text);
  }
  return cwd;
}

function stack(cwd: string, args: string[], cli = resolve("src/cli/main.ts")) {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1", VARLOCK_TELEMETRY_DISABLED: "1" };
  for (const key of Object.keys(env))
    if (/^(?:_+VARLOCK|_STACK_|APP_ENV$|NODE_ENV$)/.test(key)) delete env[key];
  return spawnSync("bun", ["--no-env-file", cli, ...args], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 30000,
  });
}

test.each([
  { extra: [] },
  { entries: { "run command": "src/op.ts" } },
  { entries: { "--help": "src/op.ts" } },
  { entries: { op: "src/../op.ts" } },
  { entries: { op: "src/op.d.ts" } },
  { entries: { op: "src/*.ts" } },
  { entries: { op: "index.js" } },
  { assets: [""] },
  { assets: ["/private/file"] },
  { assets: ["C:\\private\\file"] },
  { assets: ["src/public/private.txt"] },
  { assets: ["dist/server/**"] },
  { assets: ["node_modules/pkg/data"] },
  { assets: ["private/.env.production"] },
  { assets: ["private/.npmrc"] },
  { assets: ["private/key.pem"] },
  { assets: ["private/secrets.json"] },
  { assets: ["!ignore"] },
  { assets: ["private/../data"] },
  { dependencies: ["pkg@1.2.3"] },
  { dependencies: ["@scope/pkg/subpath"] },
  { dependencies: ["../package"] },
])("rejects unsafe standalone config %j", (standalone) => {
  expect(() => parseStackConfig({ standalone }, "fixture")).toThrow("standalone");
});

test("declared commands, hooks and assets work from source and a relocated build", async () => {
  const standalone = {
    entries: {
      "storage:check": "src/operator/check.ts",
      "import:published": "src/operator/import.ts",
    },
    assets: ["prompts/**/*.txt", "prompts/en/label.txt"],
  };
  const cwd = await project({
    "stack.config.ts": `export default { standalone: ${JSON.stringify(standalone)},
      scripts: { start: { pre: "storage:check" }, worker: { pre: "storage:check" } } }`,
    "package.json": '{"name":"operator","dependencies":{"@prinpo/stack":"*"}}',
    "src/index.html": "<html><head></head><body>hello</body></html>",
    "src/public/logo.txt": "logo",
    "src/server/index.ts": 'console.log("http")',
    "src/server/worker.ts": 'console.log(process.env._STACK_JOBS_CHECK ? "check" : "worker")',
    "src/operator/check.ts": `import { readServerAsset } from "@prinpo/stack/assets";
      console.log("hook", process.env.APP_ENV, (await readServerAsset("prompts/en/label.txt")).toString());
      if (process.env.APP_ENV === "blocked") process.exit(17);`,
    "src/operator/import.ts": `import { readPublicAsset, readServerAsset } from "@prinpo/stack/assets";
      const name = "./plugin.ts";
      const { value } = await import(name);
      console.log(JSON.stringify([process.env.NODE_ENV, process.env.APP_ENV, value,
        (await readPublicAsset("logo.txt")).toString(), (await readServerAsset("prompts/name.txt")).toString(), ...process.argv.slice(2)]));`,
    "src/operator/plugin.ts":
      'const next = "./nested"; export const { value } = await import(next);',
    "src/operator/nested.ts":
      'import text from "./data.txt" with { type: "text" }; export const value = text;',
    "src/operator/data.txt": "dependency",
    "prompts/en/label.txt": "private",
    "prompts/name.txt": "name",
    "prompts/unused.md": "unused",
  });
  const args = ["--help", "--env", "other", "two words", "$(exit 1)", "--", ""];
  const command = ["run", "import:published", "--env", "staging", "--", ...args];
  const source = stack(cwd, command);
  expect(source.status, source.stderr).toBe(0);
  expect(JSON.parse(source.stdout)).toEqual([
    "development",
    "staging",
    "dependency",
    "logo",
    "name",
    ...args,
  ]);
  expect(stack(cwd, ["run", "toString"]).stderr).toContain("Unknown standalone entry");
  expect(stack(cwd, ["run", "storage:check", "--built"]).status).toBe(1);
  const doctor = stack(cwd, ["doctor", "--json"]);
  expect(JSON.parse(doctor.stdout).config.scripts).toEqual([
    { command: "start", phase: "pre", name: "storage:check", ready: true },
    { command: "worker", phase: "pre", name: "storage:check", ready: true },
  ]);
  const build = stack(cwd, ["build", "--standalone", "--strict-tracing"]);
  expect(build.status, build.stdout + build.stderr).toBe(0);
  expect(
    JSON.parse(await readFile(join(cwd, "dist/manifest.json"), "utf8")).config.standalone,
  ).toEqual(standalone);
  await writeFile(join(cwd, "prompts/name.txt"), "changed");
  expect(JSON.parse(stack(cwd, command).stdout)[4]).toBe("name");
  expect(JSON.parse(stack(cwd, ["run", "--source", ...command.slice(1)]).stdout)[4]).toBe(
    "changed",
  );
  const target = await mkdtemp(join(tmpdir(), "stack-operator-"));
  onTestFinished(() => rm(target, { recursive: true, force: true }));
  await cp(join(cwd, "dist/standalone"), join(target, "app"), {
    recursive: true,
    verbatimSymlinks: true,
  });
  await rm(cwd, { recursive: true, force: true });
  const app = join(target, "app");
  const run = (args: string[]) => stack(app, args, join(app, "node_modules/.bin/stack"));
  const relocated = run(command);
  expect(relocated.status, relocated.stderr).toBe(0);
  expect(JSON.parse(relocated.stdout)).toEqual([
    "production",
    "staging",
    "dependency",
    "logo",
    "name",
    ...args,
  ]);
  await expect(readFile(join(app, "dist/server/prompts/unused.md"))).rejects.toThrow();
  await expect(readFile(join(app, "dist/client/prompts/name.txt"))).rejects.toThrow();
  for (const [command, label] of [
    ["start", "http"],
    ["worker", "worker"],
  ]) {
    const result = run([command, "--env", "staging"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(`hook staging private\n${label}`);
    const blocked = run([command, "--env", "blocked"]);
    expect(blocked.status, blocked.stderr).toBe(17);
    expect(blocked.stdout.trim()).toBe("hook blocked private");
  }
  const check = run(["worker", "--check", "--env", "blocked"]);
  expect(check.status, check.stderr).toBe(0);
  expect(check.stdout.trim()).toBe("check");
  await rm(join(app, "dist/server/prompts/name.txt"));
  const missing = run(["verify", "--standalone"]);
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain("prompts/name.txt");
}, 60000);

test("run rejects invalid manifests and symlinked built entries without falling back to source", async () => {
  const cwd = await project({
    "stack.config.ts": 'throw new Error("should not load source")',
    "dist/server/other.ts": 'console.log("should not run")',
  });
  await symlink("other.ts", join(cwd, "dist/server/check.ts"));
  for (const [path, message] of [
    ["../other.ts", "Invalid build manifest"],
    ["check.ts", "Symlink"],
    ["missing.ts", "Missing runtime file"],
  ]) {
    await writeFile(
      join(cwd, "dist/manifest.json"),
      JSON.stringify({
        version: 3,
        backend: true,
        worker: false,
        frontend: false,
        database: false,
        config: { standalone: { entries: { check: path } } },
      }),
    );
    const result = stack(cwd, ["run", "check"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(result.stdout).toBe("");
  }
});

test("keeps Bun's runtime graph for syntax unsupported by the extra import scanner", async () => {
  const cwd = await project({
    "src/server/index.ts":
      'import json from "./test.json" assert {type:"json"}; console.log(json.value);',
    "src/server/test.json": '{"value":"from Bun"}',
  });
  const build = stack(cwd, ["build"]);
  expect(build.status, build.stderr).toBe(0);
  await rm(join(cwd, "src"), { recursive: true });
  const result = stack(cwd, ["start"]);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe("from Bun");
});

test.each([
  [{ entries: { missing: "missing.ts" } }, /Missing runtime file.*missing.ts/],
  [{ entries: { link: "linked.ts" } }, /Symlink.*linked.ts/],
  [{ entries: { indirect: "indirect.ts" } }, /Symlink.*linked.ts/],
  [{ assets: ["data/*.md"] }, /No files matched.*data/],
  [{ assets: ["link/*.txt"] }, /Symlink.*link/],
  [{ assets: ["data/*.txt"] }, /Symlink.*linked.txt/],
  [{ assets: ["config/*"] }, /Unsafe.*\.env.local/],
] as const)("build rejects missing or unsafe inputs %j", async (standalone, message) => {
  const cwd = await project({
    "stack.config.ts": `export default { standalone: ${JSON.stringify(standalone)} }`,
    "src/server/index.ts": "console.log('http')",
    "indirect.ts": 'import "./linked"',
    "config/.env.local": "TOKEN=do-not-show",
    "config/public.txt": "safe",
    "data/file.txt": "data",
  });
  await symlink("src/server/index.ts", join(cwd, "linked.ts"));
  await symlink("config", join(cwd, "link"));
  await symlink("../config/public.txt", join(cwd, "data/linked.txt"));
  const result = stack(cwd, ["build"]);
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(message);
  expect(result.stderr).not.toContain("do-not-show");
  await expect(readFile(join(cwd, "dist/manifest.json"))).rejects.toThrow();
});

test("asset reads reject undeclared paths, traversal and links in both roots", async () => {
  const cwd = await project({
    "stack.config.ts":
      'export default { standalone: { entries: { test: "test.ts" }, assets: ["private/**"] } }',
    "test.ts": `import { readPublicAsset, readServerAsset } from "@prinpo/stack/assets";
      import { rejects } from "node:assert/strict";
      for (const path of ["../secret.txt", "/etc/passwd", "sub/../../secret.txt", "a\\\\b", ""]) {
        await rejects(readPublicAsset(path), /Unsafe/);
        await rejects(readServerAsset(path), /Unsafe/);
      }
      await rejects(readServerAsset("other.txt"), /not declared/);
      await rejects(readServerAsset("private/.env"), /Unsafe/);
      await rejects(readPublicAsset(".vite/stack.json"), /Unsafe/);
      await rejects(readPublicAsset("link/secret.txt"), /Symlink/);
      await rejects(readServerAsset("private/link"), /Symlink/);`,
    "src/public/logo.txt": "logo",
    "private/.env": "TOKEN=do-not-show",
    "secret.txt": "secret",
  });
  await symlink("../..", join(cwd, "src/public/link"));
  await symlink("../secret.txt", join(cwd, "private/link"));
  const result = stack(cwd, ["run", "test"]);
  expect(result.status, result.stderr).toBe(0);
});

test("ordinary builds and inventories preserve Bun's optional and unreachable local imports", async () => {
  const cwd = await project({
    "package.json": "{}",
    "src/server/index.ts": `
      if (false) await import("./never");
      try { require("./addon.platform"); } catch { console.log("portable"); }
    `,
  });
  const inventory = stack(cwd, ["build", "--inputs", "--json"]);
  expect(inventory.status, inventory.stderr).toBe(0);
  expect(JSON.parse(inventory.stdout).runtime).toEqual(["src/server/index.ts"]);
  const build = stack(cwd, ["build"]);
  expect(build.status, build.stderr).toBe(0);
  const started = stack(cwd, ["start"]);
  expect(started.status, started.stderr).toBe(0);
  expect(started.stdout.trim()).toBe("portable");
});
