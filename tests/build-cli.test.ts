import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, expect, test } from "vite-plus/test";

import { version } from "../package.json";
import { createTestDirectory } from "./test-utils/directory";

const cli = resolve("src/cli/main.ts");
const directories: string[] = [];
afterEach(async () => {
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function application() {
  const cwd = await createTestDirectory("build-report");
  directories.push(cwd);
  await mkdir(join(cwd, "src/server"), { recursive: true });
  await writeFile(
    join(cwd, "src/server/index.ts"),
    'throw new Error("never execute the application during analysis")',
  );
  await writeFile(
    join(cwd, "stack.config.ts"),
    'export default { scripts: { build: { pre: "prepare:app" } } };',
  );
  await writeFile(
    join(cwd, "package.json"),
    JSON.stringify({
      dependencies: { "@prinpo/stack": version },
      scripts: { "prepare:app": "echo hook-output && touch ran-hook" },
    }),
  );
  return (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ["--no-env-file", cli, ...args, "--json"],
      {
        cwd,
        encoding: "utf8",
        timeout: 20000,
        env: { ...process.env, VARLOCK_TELEMETRY_DISABLED: "1" },
      },
    );
    expect(stdout, stderr).toBeTruthy();
    return { cwd, status, stderr, report: JSON.parse(stdout) };
  };
}

test("build inventory is read-only and standalone JSON is isolated from hook output", async () => {
  const run = await application();
  const inputs = run("build", "--inputs");
  expect(inputs.status, inputs.stderr).toBe(0);
  expect(inputs.report.runtime).toContain("src/server/index.ts");
  expect(existsSync(join(inputs.cwd, "ran-hook"))).toBe(false);
  const result = run(
    "build",
    "--standalone",
    "--analyze",
    "--strict-tracing",
    "--max-size",
    "100MB",
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toContain("hook-output");
  expect(result.report).toMatchObject({
    ok: true,
    standalone: {
      fallbacks: [],
      files: expect.any(Number),
      packages: expect.any(Number),
      bytes: expect.any(Number),
      traceMs: expect.any(Number),
      copyMs: expect.any(Number),
      verifyMs: expect.any(Number),
      analysis: {
        packages: expect.arrayContaining([expect.objectContaining({ name: "@prinpo/stack" })]),
      },
    },
  });
  expect(result.report.standalone.analysis.bytes).toBe(result.report.standalone.bytes);
  const failed = run("build", "--standalone", "--max-size", "1KB");
  expect(failed.status).toBe(1);
  expect(failed.stderr).toContain("exceeds budget");
  expect(failed.report.ok).toBe(false);
  expect(existsSync(join(failed.cwd, "dist/standalone"))).toBe(false);
  expect(existsSync(join(failed.cwd, "dist/manifest.json"))).toBe(false);
}, 30000);

test("browser size gate rejects a new frontend before publishing a manifest", async () => {
  const run = await application();
  const { cwd } = run("build", "--inputs");
  await writeFile(join(cwd, "src/index.html"), "<html><body>Frontend</body></html>");
  const failed = run("build", "--max-browser-size", "1B");
  expect(failed.stderr).toContain("Browser size");
  expect(failed.status).toBe(1);
  expect(existsSync(join(cwd, "dist/manifest.json"))).toBe(false);
}, 15000);

test("doctor checks direct Better Auth declarations even before installation", async () => {
  const run = await application();
  const { cwd } = run("build", "--inputs");
  await writeFile(
    join(cwd, "package.json"),
    JSON.stringify({ dependencies: { "better-auth": "1.0.0" } }),
  );
  const result = run("doctor");
  expect(result.status).toBe(1);
  expect(result.report.dependencyIssues.join(" ")).toContain("better-auth");
});

test("opaque prestart can dispatch a helper that would otherwise be trimmed", async () => {
  const run = await application();
  const { cwd } = run("build", "--inputs");
  await writeFile(
    join(cwd, "package.json"),
    JSON.stringify({
      dependencies: { "@prinpo/stack": version },
      scripts: {
        "prepare:app": "echo prepare",
        prestart: "bun run prepare:storage",
        "prepare:storage": "echo storage-ready",
      },
    }),
  );
  await writeFile(join(cwd, "src/server/index.ts"), 'console.log("app-ready")');
  const result = run("build", "--standalone");
  expect(result.status, result.stderr).toBe(0);
  expect(result.report.standalone.fallbacks).toContain('startup script "prestart"');
  const app = spawnSync(process.execPath, ["run", "start"], {
    cwd: join(cwd, "dist/standalone"),
    encoding: "utf8",
    timeout: 5000,
  });
  expect(app.status, app.stderr).toBe(0);
  expect(app.stdout).toContain("storage-ready\napp-ready");
}, 15000);

test("browser recommendations join emitted Vite modules to traced and verified deployment imports", async () => {
  const run = await application();
  const { cwd } = run("build", "--inputs");
  const write = (file: string, value: string) => writeFile(join(cwd, file), value);
  const names = [
    "@demo/ui",
    "worker-only",
    "server-too",
    "explicit-dep",
    "unreachable",
    "custom-jsx",
    "operator-dep",
    "resolved",
    "pdf",
  ];
  for (const name of names) {
    const dir = "node_modules/" + name;
    await mkdir(join(cwd, dir), { recursive: true });
    await write(dir + "/package.json", JSON.stringify({ name, main: "index.js" }));
    await write(dir + "/index.js", 'console.log("browser module")');
  }
  await write("node_modules/custom-jsx/jsx-runtime.js", "export function jsx() {}");
  await write(
    "package.json",
    JSON.stringify({
      dependencies: {
        "@prinpo/stack": version,
        ...Object.fromEntries(names.map((name) => [name, "1"])),
      },
      scripts: { prestart: "stack run check" },
    }),
  );
  await write(
    "stack.config.ts",
    'export default {standalone:{entries:{check:"src/server/check.ts"},dependencies:["explicit-dep"]}}',
  );
  await write(
    "src/server/check.ts",
    'const dependency = "operator-dep?token=redacted"; await import(dependency);',
  );
  await write(
    "src/server/markup.tsx",
    "/** @jsxImportSource custom-jsx */\nexport const element = <div />",
  );
  await write(
    "src/server/index.ts",
    `
    import "./markup";
    type Hook = { require: boolean; createRequire: Function };
    const settings = { require: true };
    const unrelated = "@demo/ui";
    require("server-too");
    import.meta.resolve("resolved");
    await import("pdf/" + process.argv[2]);
    if (process.env.NODE_ENV !== "production") await import("@demo/ui");
  `,
  );
  await mkdir(join(cwd, "src/routes"));
  await write(
    "src/routes/__root.tsx",
    'import {createRootRoute} from "@prinpo/stack/react"; export const Route = createRootRoute();',
  );
  await write(
    "vite.config.ts",
    'import {stack} from "@prinpo/stack/vite"; export default {plugins: [stack()], resolve: {alias: {"ui-alias":"@demo/ui"}}}',
  );
  await write("src/index.html", '<script type="module" src="/main.ts"></script>');
  await write(
    "src/main.ts",
    `
    import "ui-alias";
    import "server-too";
    import "explicit-dep";
    import "operator-dep";
    import "pdf";
    import "custom-jsx";
    import "resolved";
    new Worker(new URL("./web-worker.ts", import.meta.url), {type: "module"});
  `,
  );
  await write("src/web-worker.ts", 'import "worker-only";');
  await write("src/unreachable.ts", 'import "unreachable";');
  const first = run("build", "--standalone", "--analyze", "--strict-tracing");
  expect(first.status, first.stderr).toBe(0);
  expect(first.report.standalone.analysis.browserOnlyCandidates).toEqual([
    "@demo/ui",
    "worker-only",
  ]);
  expect(JSON.stringify(first.report)).not.toContain(cwd);
  const artifact = join(cwd, "dist/standalone");
  const inventory = await readFile(join(artifact, ".stack-inventory.json"), "utf8");
  expect(inventory).not.toContain("token=redacted");
  expect(JSON.parse(inventory).computed["dist/server/src/server/check.ts"]).toEqual([
    "operator-dep",
  ]);
  const verify = () =>
    spawnSync(
      process.execPath,
      ["--no-env-file", "node_modules/.bin/stack", "verify", "--standalone", "--json"],
      { cwd: artifact, encoding: "utf8", timeout: 10000 },
    );
  const valid = verify();
  expect(valid.status, valid.stderr + valid.stdout).toBe(0);
  await rm(join(artifact, "node_modules/operator-dep"));
  const broken = verify();
  expect(broken.status).toBe(1);
  expect(broken.stdout).toContain("operator-dep");
  expect(await readFile(join(artifact, ".stack-inventory.json"), "utf8")).toBe(inventory);
  await write("src/server/check.ts", 'await import("@demo/" + process.argv[2]);');
  const next = run("build", "--standalone", "--analyze", "--strict-tracing");
  expect(next.status, next.stderr).toBe(0);
  expect(next.report.standalone.analysis.browserOnlyCandidates).toEqual([
    "operator-dep",
    "worker-only",
  ]);
  await write("src/server/check.ts", "await import(process.argv[2]);");
  const opaque = run("build", "--standalone", "--analyze");
  expect(opaque.status, opaque.stderr).toBe(0);
  expect(opaque.report.standalone.fallbacks[0]).toContain("check.ts:1:7");
  expect(opaque.report.standalone.analysis.browserOnlyCandidates).toEqual([]);
}, 45000);
