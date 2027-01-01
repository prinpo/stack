import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";

import {
  analyzeStandalone,
  type buildInputs,
  parseBudget,
  printAnalysis,
} from "../src/cli/build-analysis";
import { createTestDirectory, stackRoot } from "./test-utils/directory";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function write(root: string, files: Record<string, string>) {
  for (const [file, contents] of Object.entries(files)) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  }
}

async function project(files: Record<string, string>) {
  const root = await createTestDirectory("build-analysis");
  dirs.push(root);
  write(root, files);
  return root;
}

function run(cwd: string, call: string) {
  const module = JSON.stringify(resolve(stackRoot, "src/cli/build-analysis.ts"));
  const script = `import { buildInputs, analyzeStandalone } from ${module}; console.log(JSON.stringify(await ${call}));`;
  return JSON.parse(
    execFileSync("bun", ["--no-env-file", "-e", script], { cwd, encoding: "utf8", timeout: 10000 }),
  );
}

function link(from: string, name: string, to: string) {
  const at = join(from, "node_modules", name);
  mkdirSync(dirname(at), { recursive: true });
  symlinkSync(relative(dirname(at), to), at);
}

test("standalone analysis counts physical package copies once and separates shared ownership from optional peers", async () => {
  const root = await project({
    "package.json": JSON.stringify({ dependencies: { "@demo/mail": "*", renderer: "*" } }),
    "dist/client/index.html": "hello",
    "dist/client/index.js.map": "app",
  });
  const add = (name: string, version: string, metadata: object = {}) => {
    const dir = join(root, "node_modules/.stack", version, "node_modules", name);
    write(dir, { "package.json": JSON.stringify({ name, version, ...metadata }) });
    return dir;
  };
  const mail = add("@demo/mail", "1", { dependencies: { helper: "*", common: "*", omitted: "*" } });
  const renderer = add("renderer", "1", { dependencies: { helper: "*", common: "*" } });
  const common = add("common", "1", {
    peerDependencies: { "@demo/mail": "*" },
    peerDependenciesMeta: { "@demo/mail": { optional: true } },
    dependencies: { cycle: "*" },
  });
  const cycle = add("cycle", "1", { dependencies: { common: "*" } });
  const old = add("helper", "1");
  const current = add("helper", "2");
  link(root, "@demo/mail", mail);
  link(root, "renderer", renderer);
  link(mail, "helper", old);
  link(renderer, "helper", current);
  link(mail, "common", common);
  link(renderer, "common", common);
  link(common, "cycle", cycle);
  link(cycle, "common", common);
  link(common, "@demo/mail", mail);
  link(join(root, "node_modules/.stack"), "helper", current);
  write(current, { "index.d.mts": "123", "lib/index.js.map": "12345", "index.d.ts.map": "12" });
  write(old, { "index.d.cts": "12", "index.d.ts": "1234" });
  const report = await analyzeStandalone(root, new Set(["@demo/mail", "renderer"]));
  // An optional peer can be in use despite having only one owner.
  expect(report.browserOnlyCandidates).toEqual(["renderer"]);
  expect(report.packages).toHaveLength(6);
  const pkg = (name: string) => report.packages.find((p) => p.name === name)!;
  expect(pkg("cycle").inclusionPaths).toEqual([
    ["@demo/mail", "common", "cycle"],
    ["renderer", "common", "cycle"],
  ]);
  expect(pkg("common").dependencies).toContainEqual(
    expect.objectContaining({ name: "@demo/mail", kind: "optional peer" }),
  );
  expect(pkg("@demo/mail").owners).toEqual(["@demo/mail"]);
  expect(report.sharedBytes).toBe(pkg("common").bytes + pkg("cycle").bytes);
  expect(
    report.directDependencies.reduce((sum, dep) => sum + dep.exclusiveBytes, report.sharedBytes),
  ).toBe(report.dependencyBytes);
  expect(report.application.sourceMapBytes).toBe(3);
  expect(report.sourceMapBytes).toBe(7);
  expect(report.declarationBytes).toBe(9);
  expect(report.duplicateVersions).toEqual([{ name: "helper", versions: ["1", "2"] }]);
  const manifests = [root, mail, renderer, common, cycle, old, current].reduce(
    (sum, dir) => sum + statSync(join(dir, "package.json")).size,
    0,
  );
  expect(report.bytes).toBe(manifests + 5 + 3 + 7 + 9);
  expect(JSON.stringify(report)).not.toContain(root);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  printAnalysis(report);
  const output = log.mock.calls.flat().join("\n");
  expect(output).toContain("renderer → common → cycle");
  expect(output).toContain("Duplicate versions of helper");
  expect(output).toContain("7 B of source maps and 9 B of declarations");
});

test("aliases share one physical copy and analysis never follows dependencies outside the deployment", async () => {
  const root = await project({
    "package.json": JSON.stringify({ dependencies: { alias: "*", original: "*" } }),
    "node_modules/original/package.json": JSON.stringify({ name: "original", version: "1" }),
  });
  link(root, "alias", join(root, "node_modules/original"));
  const report = await analyzeStandalone(root);
  expect(report.packages).toHaveLength(1);
  expect(report.packages[0].owners).toEqual(["alias", "original"]);
  expect(report.sharedBytes).toBe(report.dependencyBytes);
  expect(report.duplicateVersions).toEqual([]);
  link(root, "escape", await project({ "package.json": "{}" }));
  await expect(analyzeStandalone(root)).rejects.toThrow("outside node_modules: escape");
});

test("inputs use workspace-relative paths for source, configuration, deployment, assets and shared test helpers", async () => {
  const root = await project({
    "package.json": JSON.stringify({ workspaces: ["apps/*", "packages/*"] }),
    "bun.lock": "",
    "tsconfig.base.json": "{}",
    "apps/site/package.json": JSON.stringify({
      dependencies: { "@demo/ui": "workspace:*" },
      scripts: { build: "echo secret-script-value" },
    }),
    "apps/site/stack.config.ts":
      'export default { standalone: { entries: { load: "tools/load.ts" }, assets: ["templates/**/*.txt"], dependencies: ["adapter"] } };',
    "apps/site/vite.config.ts": 'import "../../helpers/vite"; throw new Error("do not run")',
    "helpers/vite.ts": "throw new Error('do not run')",
    "tests/unrelated.test.ts": "",
    "apps/site/src/index.html": "",
    "apps/site/src/server/index.ts": 'import "./data";',
    "apps/site/src/server/data.ts": "throw new Error('do not run')",
    "apps/site/src/server/worker.ts": "",
    "apps/site/src/public/logo.svg": "",
    "apps/site/tools/load.ts": 'import "./helper";',
    "apps/site/tools/helper.ts": "",
    "apps/site/drizzle.config.ts": "throw new Error('do not run')",
    "apps/site/migrations/0001/migration.sql": "",
    "apps/site/templates/mail/welcome.txt": "private",
    "apps/site/templates/mail/.env.txt": "hidden",
    "apps/site/templates/other.bin": "",
    "apps/site/env/server/.env.schema": "TOKEN=secret-schema-value",
    "apps/site/env/server/.env.production": "secret-profile-value",
    "apps/site/.npmrc": "hidden",
    "apps/site/tests/ui.test.ts":
      'if (process.env.NODE_ENV !== "production") { const file = "../../../helpers/browser"; await import(file) }',
    "helpers/browser.ts": 'import "./setup";',
    "helpers/setup.ts": "throw new Error('do not run')",
    "packages/ui/package.json": JSON.stringify({
      name: "@demo/ui",
      dependencies: { common: "workspace:*" },
    }),
    "packages/ui/src/index.ts": "",
    "packages/ui/src/private.key": "",
    "packages/ui/secrets.json": "secret-value",
    "packages/ui/credentials/id": "",
    "packages/ui/.env": "",
    "packages/ui/node_modules/a/index.ts": "",
    "packages/common/package.json": JSON.stringify({ name: "common" }),
    "packages/adapter/package.json": JSON.stringify({ name: "adapter" }),
    "packages/other/package.json": JSON.stringify({ name: "unused" }),
    "apps/site/dist/standalone/package.json": "",
  });
  const cwd = join(root, "apps/site");
  symlinkSync(join(root, "helpers"), join(cwd, "src/linked"));
  const report: Awaited<ReturnType<typeof buildInputs>> = run(cwd, "buildInputs()");
  expect(report.directory).toBe("apps/site");
  expect(report.application).toContain("apps/site/src/public/logo.svg");
  expect(report.workspace.map(({ name }) => name).sort()).toEqual([
    "@demo/ui",
    "adapter",
    "common",
  ]);
  expect(report.workspace.find(({ name }) => name === "@demo/ui")?.files).toEqual([
    "packages/ui/package.json",
    "packages/ui/src/index.ts",
  ]);
  expect(report.build).toEqual(
    expect.arrayContaining([
      "package.json",
      "bun.lock",
      "tsconfig.base.json",
      "apps/site/vite.config.ts",
      "helpers/vite.ts",
      "apps/site/stack.config.ts",
    ]),
  );
  expect(report.runtime).toEqual(
    [
      "drizzle.config.ts",
      "env/server/.env.schema",
      "migrations/0001/migration.sql",
      "src/server/data.ts",
      "src/server/index.ts",
      "src/server/worker.ts",
      "tools/helper.ts",
      "tools/load.ts",
    ].map((file) => "apps/site/" + file),
  );
  expect(report.assets).toEqual(["apps/site/templates/mail/welcome.txt"]);
  expect(report.verification).toEqual([
    "apps/site/tests/ui.test.ts",
    "helpers/browser.ts",
    "helpers/setup.ts",
  ]);
  expect(JSON.stringify(report)).not.toMatch(
    /secret-|\.env\.production|\.env\.txt|\.npmrc|node_modules|dist\/|linked/,
  );
  expect(JSON.stringify(report)).not.toContain(root);
});

test("size budgets accept bytes, decimal and binary units and reject malformed or unsafe limits", () => {
  expect(parseBudget("150MB")).toBe(150_000_000);
  expect(parseBudget("1.5 MiB")).toBe(1_572_864);
  expect(parseBudget("2kb")).toBe(2000);
  expect(parseBudget("32")).toBe(32);
  for (const input of ["", "0", "-1MB", "150MBB", "1e9", "2 MB extra", "9007199254740992"])
    expect(() => parseBudget(input)).toThrow(/positive size/);
});
