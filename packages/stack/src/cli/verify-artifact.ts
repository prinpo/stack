import { readFileSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { isBuiltin } from "node:module";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";

import { readBuildManifest } from "../build-manifest";
import { builtDatabase } from "../database/files";
import { runtimeFile } from "../runtime-files";
import { readPages } from "../static/manifest";
import { builtHttpEntry, builtWorkerEntry, isFile, outputs } from "./project";
import { type Manifest, manifestAt } from "./workspace";

const root = process.cwd();
const stack = "node_modules/@prinpo/stack";
const inventorySchema = z.object({
  files: z.array(z.string()),
  workspaces: z.array(z.string()),
  computed: z.record(z.string(), z.array(z.string())).optional(),
});

function inside(base: string, file: string) {
  const path = relative(base, file);
  return path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path);
}

// Inspect links without descending into them. Package cycles are legitimate, dangling
// links and absolute targets (even ones pointing into the current build) are not.
function checkLinks(directory: string) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) checkLinks(path);
    if (!entry.isSymbolicLink()) continue;
    const target = readlinkSync(path);
    // A link such as ../standalone/file breaks when the root is renamed.
    let depth = relative(root, directory).split(sep).filter(Boolean).length;
    for (const part of target.split(sep)) {
      if (part === "..") depth--;
      else if (part && part !== ".") depth++;
      if (isAbsolute(target) || depth < 0)
        throw new Error(`Standalone link escapes relocation: ${relative(root, path)}`);
    }
    let real;
    try {
      real = realpathSync(path);
    } catch {
      throw new Error(`Broken standalone link: ${relative(root, path)}`);
    }
    if (!inside(root, real))
      throw new Error(`Standalone link escapes artifact: ${relative(root, path)}`);
  }
}

function file(path: string) {
  if (isAbsolute(path) || path.split(sep).includes("..") || !isFile(path))
    throw new Error(`Missing or invalid standalone file: ${path}`);
  return realpathSync(path);
}

function checkHooks(app: Manifest, manifest: ReturnType<typeof readBuildManifest>) {
  const entries = manifest.config.standalone?.entries ?? {};
  const scripts = app.scripts ?? {};
  const programs: string[] = [];
  const hooks = ["prestart", "poststart", "preworker", "postworker"];
  for (const name of [manifest.config.scripts?.start?.pre, manifest.config.scripts?.worker?.pre]) {
    if (!name || Object.hasOwn(entries, name)) continue;
    if (!Object.hasOwn(scripts, name))
      throw new Error(`Missing standalone startup script: ${name}`);
    hooks.push(name);
  }
  for (const name of hooks) {
    if (!Object.hasOwn(scripts, name)) continue;
    const command = scripts[name];
    if (typeof command !== "string" || !command.trim())
      throw new Error(`Invalid startup script: ${name}`);
    const run = /^(?:bun\s+(?:run\s+)?)?stack\s+run\s+([\w.:-]+)$/.exec(command.trim());
    if (run && !Object.hasOwn(entries, run[1]))
      throw new Error(`Startup script ${name} refers to missing standalone entry ${run[1]}`);
    const script = /^(?:bun|node)\s+(?:run\s+)?((?:\.\/)?(?:src|dist)\/[\w./-]+)(?:\s|$)/.exec(
      command.trim(),
    );
    if (script) programs.push(script[1]);
  }
  return programs;
}

// Use the CLI for transforms. Bun.Transpiler.transformSync can run application
// macros even in a Bun process launched with --no-macros.
function productionCode(path: string) {
  const result = Bun.spawnSync({
    cmd: [
      process.execPath,
      "--config=/dev/null",
      "--no-env-file",
      "--no-install",
      "--no-macros",
      "build",
      "--no-bundle",
      "--target=bun",
      "--define",
      'process.env.NODE_ENV="production"',
      path,
    ],
    stderr: "pipe",
  });
  if (result.exitCode !== 0)
    throw new Error(`Cannot inspect production imports in ${relative(root, path)}`);
  return result.stdout.toString();
}

// The deployed CLI omits Babel. Bun also accepts syntax outside Babel's parser,
// e.g. legacy JSON import assertions. Apply the same production define as build.
async function scanner() {
  const source = inside(root, import.meta.path) ? undefined : await import("./import-graph");
  const jsx = new Bun.Transpiler({ loader: "tsx" });
  const ts = new Bun.Transpiler({ loader: "ts" });
  return (path: string, computed: Set<string>) => {
    let imports: string[] | undefined;
    try {
      imports = source?.runtimeImports(path, computed);
    } catch {
      // Fall back to Bun's scanner.
    }
    const typescript = /\.[cm]?ts$/.test(path);
    if (imports && typescript) return imports;
    const code = readFileSync(path, "utf8");
    // TSX and JSX may add an implicit dependency based on the nearest tsconfig.
    // Scan emitted JS so we resolve the actual runtime and avoid phantom React imports.
    const mayUseJsx = !typescript && code.includes("<");
    if (mayUseJsx || (!imports && code.includes("NODE_ENV"))) {
      const emitted = ts.scanImports(productionCode(path)).map(({ path }) => path);
      if (!imports) return emitted;
      return [...imports, ...emitted.filter((id) => /\/jsx(?:-dev)?-runtime$/.test(id))];
    }
    return imports ?? (typescript ? ts : jsx).scanImports(code).map(({ path }) => path);
  };
}

async function checkImports(
  programs: string[],
  workspaces: Map<string, Manifest>,
  app: Manifest,
  inventory: z.infer<typeof inventorySchema>,
) {
  const imports = await scanner();
  const visited = new Set<string>();
  // The verifier sees the actual targets of aliases and implicit JSX imports.
  // Exclude them even when a package name never occurs in the source.
  const runtime = new Set<string>();
  const computed: Record<string, string[]> = Object.create(null);
  const pending = programs.map(file);
  while (pending.length) {
    const importer = pending.pop()!;
    if (visited.has(importer) || !/\.[cm]?[jt]sx?$/.test(importer)) continue;
    visited.add(importer);
    let owner = app;
    if (inside(resolve("node_modules"), importer)) {
      // Only follow reachable workspace modules, never registry package internals,
      // which can contain platform-specific probes, optional peers and fixtures.
      const workspace = [...workspaces].find(([dir]) => inside(dir, importer));
      if (!workspace) continue;
      owner = workspace[1];
    }
    const path = relative(root, importer);
    const extra = new Set<string>();
    const requests = new Set(imports(importer, extra));
    for (const id of inventory.computed?.[path] ?? []) requests.add(id);
    for (const specifier of requests) {
      const id = specifier.split("?")[0];
      if (isBuiltin(id)) continue;
      if (owner.name === "@prinpo/stack" && ["./workspace-dev", "./import-graph"].includes(id))
        continue;
      const name = id
        .split("/")
        .slice(0, id.startsWith("@") ? 2 : 1)
        .join("/");
      const context = `${relative(root, importer)} imports ${JSON.stringify(specifier)}`;
      const hint =
        id.startsWith(".") || id.startsWith("#") || isAbsolute(id)
          ? "Check the packaged paths and aliases."
          : `Add ${name} to dependencies in ${owner.name ?? "the importing package"}. Packages listed only in devDependencies are omitted.`;
      let target: string;
      try {
        target = realpathSync(Bun.resolveSync(id, dirname(importer)));
      } catch {
        if (owner.optionalDependencies?.[name] || owner.peerDependenciesMeta?.[name]?.optional)
          continue;
        throw new Error(`Cannot resolve standalone import: ${context}. ${hint}`);
      }
      if (!inside(root, target) || isAbsolute(id) || id.startsWith("file:"))
        throw new Error(`Import outside standalone artifact: ${context}. ${hint}`);
      for (let dir = dirname(target); dir !== root; dir = dirname(dir)) {
        const parent = dirname(dir);
        if (
          basename(parent) === "node_modules" ||
          (basename(parent).startsWith("@") && basename(dirname(parent)) === "node_modules")
        ) {
          runtime.add(relative(root, dir));
          break;
        }
      }
      // Deployed verification has no Babel. Retain only successfully resolved
      // production imports from reachable modules, without query arguments.
      if (extra.has(specifier)) (computed[path] ??= []).push(id);
      pending.push(target);
    }
  }
  return { runtimePackages: [...runtime], computed };
}

async function inspect() {
  checkLinks(root);
  const inventory = inventorySchema.parse(
    JSON.parse(readFileSync(file(".stack-inventory.json"), "utf8")),
  );
  for (const path of inventory.files) file(path);
  const workspaces = new Map<string, Manifest>();
  for (const path of [stack, ...inventory.workspaces]) {
    const directory = dirname(file(`${path}/package.json`));
    workspaces.set(directory, manifestAt(directory));
  }
  file("node_modules/.bin/stack");
  file(`${stack}/src/env/.env.schema`);
  file("package.json");
  const app = manifestAt(root);
  const manifest = readBuildManifest();
  const { frontend, backend, worker, config } = manifest;
  const programs: string[] = [];
  if (backend || frontend) {
    builtHttpEntry(manifest);
    if (config.prerender) readPages(outputs.client, true);
    programs.push(`${stack}/src/cli/lifecycle.ts`);
    if (backend) programs.push(outputs.entry, outputs.serverSource);
    else programs.push(`${stack}/src/start-frontend.ts`);
  }
  if (worker) {
    programs.push(`${stack}/src/cli/worker.ts`);
    programs.push(builtWorkerEntry(manifest));
  }
  const database = builtDatabase(manifest);
  if (database) {
    programs.push(database.config);
    file(`${stack}/node_modules/drizzle-kit/bin.cjs`);
  }
  const entries = config.standalone?.entries ?? {};
  if (Object.keys(entries).length) programs.push(`${stack}/src/cli/run.ts`);
  for (const entry of Object.values(entries)) {
    runtimeFile(entry, outputs.server);
    programs.push(join(outputs.server, entry));
  }
  for (const pattern of config.standalone?.assets ?? []) {
    const glob = new Bun.Glob(`${outputs.server}/${pattern}`);
    if (!inventory.files.some((path) => glob.match(path)))
      throw new Error(`Missing standalone asset: ${pattern}`);
  }
  for (const name of config.standalone?.dependencies ?? [])
    file(`node_modules/${name}/package.json`);
  programs.push(...checkHooks(app, manifest));
  const evidence = await checkImports(programs, workspaces, app, inventory);
  return {
    http: frontend || backend,
    worker,
    migrations: !!database,
    commands: Object.keys(entries),
    ...evidence,
  };
}

export type VerifiedArtifact = Awaited<ReturnType<typeof inspect>>;

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await inspect()));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
