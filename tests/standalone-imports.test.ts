import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { importGraph, runtimeImports } from "../src/cli/import-graph";
import { stackDependencies } from "../src/cli/standalone-imports";
import { createTestDirectory } from "./test-utils/directory";

let directory: string;
beforeEach(async () => {
  directory = await createTestDirectory("standalone-imports");
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

async function program(source: string, name = "app.ts") {
  const file = join(directory, name);
  await Bun.write(file, source);
  return file;
}

async function trace(source: string) {
  await program(source);
  const reasons: string[] = [];
  const dependencies = await stackDependencies(
    process.cwd(),
    importGraph([directory]),
    false,
    reasons,
  );
  expect(reasons).toEqual([]);
  expect(dependencies).toBeDefined();
  return dependencies!;
}

test("the verifier sees only runtime imports and re-exports, including TS assignments", async () => {
  const file = await program(`
    import type { Function } from "type";
    import { type Foo } from "inline-type";
    import type X = require("type-assignment");
    import { type A, value } from "mixed";
    import "side-effect";
    import Y = require("assignment");
    export type * from "type-star";
    export { type B } from "type-reexport";
    export { type C, d } from "mixed-reexport";
    export * as tools from "namespace";
    export * from "star";
    type T = typeof import("type-query");
    declare module "ambient" { export * from "ambient-only" }
    const server = require("server");
    import(\`dynamic\`);
    import("data?query", { with: { type: "json" } });
    const plugin = "./plugin.ts" as const;
    await import(plugin);
    import(unknown);
    api.require("property");
  `);
  expect(runtimeImports(file)).toEqual([
    "mixed",
    "side-effect",
    "assignment",
    "mixed-reexport",
    "namespace",
    "star",
    "server",
    "dynamic",
    "data?query",
    "./plugin.ts",
  ]);
  expect(runtimeImports(await program('export * from "declarations"', "app.d.mts"))).toEqual([]);
});

test("erased TS and property names do not retain unused Blocks or the compiler", async () => {
  const dependencies = await trace(`
    export type Hook = { require: boolean; createRequire: Function; eval(): void };
    interface Loader { [require]: typeof eval }
    declare namespace Native { export import db = require("@prinpo/stack/database") }
    import { type fromTypes, openapi } from "@prinpo/stack/openapi";
    import type { Queue } from "@prinpo/stack/jobs";
    class Handler<Function> {
      declare [require]: Function;
      createRequire() {}
      get require() { return false }
    }
    abstract class AbstractHandler { abstract [require]: boolean }
    const obj = { require: true, createRequire() {}, Function: false, eval: 1 };
    const { require: enabled } = obj;
    obj.require; obj?.eval; obj.createRequire();
    enum Operation { require, Function }
    const checked = obj satisfies Pick<Hook, "require">;
    export { checked as require };
  `);
  expect(dependencies).toContain("@elysia/openapi");
  for (const name of ["typescript", "drizzle-orm", "bullmq", "@babel/parser", "auth"])
    expect(dependencies).not.toContain(name);
});

test("runtime TypeScript expressions and static CommonJS calls keep their Blocks", async () => {
  const dependencies = await trace(`
    namespace Native { export const db = require("@prinpo/stack/database?query") }
    enum Choice { Value = require("@prinpo/stack/jobs").value }
    const types = <unknown>import("@prinpo/stack/openapi" as const);
  `);
  expect(dependencies).toContain("drizzle-orm");
  expect(dependencies).toContain("bullmq");
  expect(dependencies).toContain("typescript");
});

test("static prefixes exclude other packages and allow fully resolved Stack entries", async () => {
  const dependencies = await trace(`
    const pdf = "@vendor/pdf" as const;
    import(\`\${pdf}/\${part}\`);
    import("pdfkit/" + part);
    const font = "@vendor/fonts/" + part;
    await import(font);
    import(\`@prinpo/stack-extra/\${part}\`);
    require("@prinpo/other/" + part);
    import(\`./\${part}\`);
    const block = "database";
    require("@prinpo/" + "stack/" + block);
  `);
  expect(dependencies).toContain("drizzle-orm");
  expect(dependencies).not.toContain("bullmq");
});

test("unknown prefixes, aliases and runtime loader references report every site", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await program(
    [
      "  import(path);",
      "require('@prinpo/stack/' + name);",
      "const alias = require;",
      "const loaders = { require };",
      "obj[eval];",
      "new Function(source);",
      "import { createRequire as make } from 'node:module';",
      "import(`@prinpo/sta${name}`);",
      "const pdf = 'pdfkit'; function load(pdf: string) { return import(pdf) }",
    ].join("\n"),
  );
  await program("const bad = ;", "broken.ts");
  await program("import '@prinpo/stack/missing';\nimport '@prinpo/stack/missing';", "missing.ts");
  const reasons = ["existing startup hook"];
  expect(
    await stackDependencies(process.cwd(), importGraph([directory]), false, reasons),
  ).toBeUndefined();
  expect(warn).not.toHaveBeenCalled();
  expect(reasons).toHaveLength(13);
  for (const reason of [
    "existing startup hook",
    "app.ts:1:3: computed dynamic import",
    "app.ts:2:1: computed require",
    "app.ts:3:15: runtime reference to require",
    "app.ts:4:19: runtime reference to require",
    "app.ts:5:5: runtime reference to eval",
    "app.ts:6:5: runtime reference to Function",
    "app.ts:7:10: createRequire",
    "app.ts:8:1: computed dynamic import",
    "app.ts:9:59: computed dynamic import",
    "broken.ts:1:13: unable to scan imports",
    "missing.ts:1:1: unable to resolve @prinpo/stack/missing",
    "missing.ts:2:1: unable to resolve @prinpo/stack/missing",
  ])
    expect(reasons).toContainEqual(expect.stringContaining(reason));
});

test("loader aliases on module and global objects stay conservative", async () => {
  const file = await program(`
    import * as native from "node:module";
    const make = native.createRequire;
    const { createRequire: other } = require("module");
    const load = globalThis["require"];
    const execute = globalThis.eval;
    const get = import.meta.require;
    module.require("known");
  `);
  expect(runtimeImports(file)).toEqual(["node:module", "module", "known"]);
  const reasons: string[] = [];
  expect(
    await stackDependencies(process.cwd(), importGraph([directory]), false, reasons),
  ).toBeUndefined();
  expect(reasons.map((reason) => reason.match(/reference to (\w+)/)?.[1])).toEqual([
    "createRequire",
    "createRequire",
    "require",
    "eval",
    "require",
  ]);
});

test("the verifier and tracer skip development-only guards and keep unknown branches", async () => {
  const source = `
    if (process.env.NODE_ENV === "development") await import("./dev.ts");
    else await import("./production.ts");
    if (process.env.NODE_ENV !== "production") require("dev-only");
    if (!(process.env.NODE_ENV === "production")) import(unknown);
    if ("development" != process.env.NODE_ENV) require("./common");
    process.env.NODE_ENV === "production" ? import("./yes") : import("./no");
    import(process.env.NODE_ENV === "development" ? "dev-tools" : "prod-tools");
    process.env.NODE_ENV !== "production" && import("@prinpo/stack/jobs");
    process.env.NODE_ENV === "production" || eval(source);
    if (feature && process.env.NODE_ENV === "development") import("./debug");
    if (feature || process.env.NODE_ENV === "development") import("./feature");
    if (process.env.APP_ENV === "development") import("./custom");
    else require("./other");
  `;
  const dependencies = await trace(source);
  expect(dependencies).not.toContain("bullmq");
  expect(runtimeImports(join(directory, "app.ts"))).toEqual([
    "./production.ts",
    "./common",
    "./yes",
    "prod-tools",
    "./feature",
    "./custom",
    "./other",
  ]);
});

test("local process bindings cannot hide runtime imports", async () => {
  const file = await program(`
    function load(process) {
      if (process.env.NODE_ENV === "development") require("local");
      else require("other");
    }
  `);
  expect(runtimeImports(file)).toEqual(["local", "other"]);
});

test("the production CLI follows operator commands but skips source-only tools", async () => {
  const commands = ["lifecycle", "worker", "jobs", "run", "preflight"];
  await program(
    [...commands, "build", "init"].map((command) => `import("./${command}");`).join("\n"),
    "src/cli/main.ts",
  );
  await program('import "frontend";', "src/start-frontend.ts");
  for (const command of commands) {
    const extra =
      command === "jobs"
        ? 'import("./jobs-dashboard/server");'
        : command === "lifecycle"
          ? 'import("./workspace-dev"); import("./import-graph");'
          : "";
    await program(`import "${command}"; ${extra}`, `src/cli/${command}.ts`);
  }
  const reasons: string[] = [];
  const dependencies = await stackDependencies(directory, [], false, reasons);
  expect(reasons).toEqual([]);
  expect(dependencies).toEqual(new Set([...commands, "frontend"]));
});

test("Bun reports individual command resolution errors with positions", async () => {
  await program('import("./run");\nimport("./preflight");\nimport("./build");', "src/cli/main.ts");
  await program("", "src/start-frontend.ts");
  const reasons: string[] = [];
  expect(await stackDependencies(directory, [], false, reasons)).toBeUndefined();
  expect(reasons).toHaveLength(2);
  expect(reasons).toContainEqual(expect.stringMatching(/main\.ts:1:8: .*Could not resolve.*run/));
  expect(reasons).toContainEqual(
    expect.stringMatching(/main\.ts:2:8: .*Could not resolve.*preflight/),
  );
});

test("package resolution probes guide tracing without forcing optional runtime imports", async () => {
  const dependencies = await trace(`
    import.meta.resolve("@prinpo/stack/jobs");
    Bun.resolveSync("another-plugin", import.meta.dir);
    require.resolve("optional-module");
    require.resolve("pdf/" + name);
  `);
  expect(dependencies).toContain("bullmq");
  expect(runtimeImports(join(directory, "app.ts"))).toEqual([]);
  const graph = importGraph([directory]);
  expect(graph.filter((edge) => "id" in edge && edge.probe)).toHaveLength(3);
  expect(graph).toContainEqual(expect.objectContaining({ prefix: "pdf/" }));
});

test("destructured package resolution stays conservative", async () => {
  await program('const {resolveSync: locate} = Bun; locate("adapter",import.meta.dir)');
  expect(importGraph([directory])).toEqual([
    expect.objectContaining({ reason: expect.stringContaining("runtime module resolution") }),
  ]);
});
