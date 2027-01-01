import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import type { StackConfig } from "../config/schema";

import { importGraph, matchesPackage } from "./import-graph";
import { stackDependencies } from "./standalone-imports";
import { manifestAt } from "./workspace";

// These tools stay out of even the full Stack runtime. Applications and
// their other dependencies can still require them independently.
const stackTools = new Set([
  "@babel/parser",
  "@babel/types",
  "@clack/prompts",
  "@evlog/cli",
  "@rollup/plugin-replace",
  "@tanstack/router-generator",
  "@tanstack/router-plugin",
  "@vitejs/plugin-react",
  "auth",
  "gt",
]);

function installedPackage(from: string, name: string) {
  if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name))
    throw new Error(`Invalid dependency name: ${name}`);
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dir === dirname(dir)) return;
  }
}

/** Include entry points outside conventional source directories, including subpath exports. */
function localFiles(source: string) {
  const pkg = manifestAt(source);
  const roots = new Set(["src", "lib", "dist", "assets", "public"]);
  const add = (entry: unknown) => {
    if (typeof entry === "string") {
      const first = entry.replace(/^\.\//, "").split("/")[0];
      if (first && !first.startsWith(".")) roots.add(first);
    } else if (entry && typeof entry === "object") Object.values(entry).forEach(add);
  };
  add([pkg.main, pkg.module, pkg.exports, pkg.files]);
  return roots;
}

const dashboardFiles = new Set([
  join(import.meta.dir, "jobs-dashboard"),
  join(import.meta.dir, "../generated/dashboard.js"),
  join(import.meta.dir, "../generated/dashboard.css"),
]);

function copy(
  source: string,
  target: string,
  {
    local,
    runtimePackage,
    files,
  }: { local?: boolean; runtimePackage?: string; files?: string[] } = {},
) {
  const roots = local ? localFiles(source) : undefined;
  const filter = (file: string) => {
    const name = basename(file);
    if (dashboardFiles.has(file)) return false;
    const stat = lstatSync(file);
    if (stat.isSymbolicLink()) return false;
    if (
      name === "node_modules" ||
      name === ".git" ||
      name === ".npmrc" ||
      name === ".env" ||
      (name.startsWith(".env.") && name !== ".env.schema")
    )
      return false;
    if (files && stat.isFile()) files.push(relative(process.cwd(), file));
    if (runtimePackage && file !== source) {
      // runKit resolves the root export and executes the pinned self-contained
      // bin.cjs. The separate API, payload and library CLI bundles are unused.
      if (runtimePackage === "drizzle-kit")
        return (
          ["package.json", "bin.cjs", "index.js", "index.mjs"].includes(name) ||
          name.startsWith("LICENSE")
        );
      if (/\.(?:[cm]?js\.map|d\.[cm]?ts(?:\.map)?)$/.test(name)) return false;
      if (runtimePackage === "zod" && file === join(source, "src")) return false;
    }
    if (!roots || file === source) return true;
    const [first] = relative(source, file).split(sep);
    return (
      roots.has(first) ||
      /^(?:package\.json|tsconfig\.json|LICENSE.*|[^/]+\.[cm]?[jt]sx?)$/.test(first)
    );
  };
  if (local) {
    mkdirSync(target, { recursive: true });
    for (const entry of readdirSync(source)) {
      const path = join(source, entry);
      if (!target.startsWith(path + sep) && filter(path))
        cpSync(path, join(target, entry), { recursive: true, filter });
    }
  } else cpSync(source, target, { recursive: true, filter });
}

function link(target: string, at: string) {
  mkdirSync(dirname(at), { recursive: true });
  symlinkSync(relative(dirname(at), target), at);
}

// Only recognize a complete entry invocation. Arguments and shell operators
// can introduce other programs or dynamic imports.
const runEntry = /^stack[ \t]+run[ \t]+([\w.:-]+)$/;
const sourceScript =
  /^(?:(?:bun|node|tsx)(?:\s+(?:run|--no-env-file))*\s+)?["']?((?:\.\/)?src\/[^\s"';|&]+)/;
const developmentScript =
  /^(?:(?:pre|post)?(?:build|dev|preview|test|install)|stack|prepare|lint|fmt|format|typecheck|jobs:dashboard)(?::|$)/;
const developmentCommand =
  /^(?:bun\s+(?:--bun\s+|run\s+)?)?(?:vp|vite|vitest|tsc|stack\s+(?:build|dev|preview|init|jobs\s+dashboard))(?:\s|$)/;

function deploymentScripts(
  scripts: Record<string, string>,
  config: StackConfig,
  startupScripts: boolean,
  fallbacks: string[],
) {
  const entries = config.standalone?.entries ?? {};
  const registered = [config.scripts?.start?.pre, config.scripts?.worker?.pre];
  if (startupScripts && !registered.some(Boolean)) fallbacks.push("unidentified startup scripts");
  // Bun runs these package scripts even when a configured pre hook is a direct entry.
  const hooks = new Set(["prestart", "poststart", "preworker", "postworker"]);
  for (const name of registered) {
    if (!name || Object.hasOwn(entries, name)) continue;
    if (!Object.hasOwn(scripts, name))
      throw new Error(`Missing startup script "${name}" in package.json or standalone.entries.`);
    hooks.add(name);
  }
  for (const name of hooks) {
    if (!Object.hasOwn(scripts, name)) continue;
    if (typeof scripts[name] !== "string" || !scripts[name].trim())
      throw new Error(`Invalid startup script "${name}" in package.json.`);
    const command = scripts[name].trim();
    const run = runEntry.exec(command);
    if (run) {
      if (!Object.hasOwn(entries, run[1]))
        throw new Error(`Startup script "${name}" requires standalone.entries["${run[1]}"].`);
      continue;
    }
    // The deployment has no root src/ directory. Leave arbitrary shell logic opaque.
    const source = sourceScript.exec(command);
    if (source)
      throw new Error(
        `Startup script "${name}" references ${source[1]} outside the standalone artifact. Declare it in standalone.entries and use stack run.`,
      );
    // A package runner also executes the helper's pre/post companions.
    // The set keeps cycles finite and lets us validate direct source references.
    const helper = /^bun\s+run\s+["']?([\w.:-]+)["']?(?:\s|$)/.exec(command)?.[1];
    if (helper && Object.hasOwn(scripts, helper)) {
      for (const prefix of ["pre", "", "post"]) hooks.add(prefix + helper);
    }
    fallbacks.push(`startup script "${name}"`);
  }

  // Opaque shell hooks can dispatch helpers by a computed name. Preserve
  // their script environment just as we preserve the full dependency graph.
  if (fallbacks.length) return { ...scripts, start: "stack start", worker: "stack worker" };
  const production = Object.fromEntries(
    Object.entries(scripts).filter(([name, script]) => {
      if (hooks.has(name)) return true;
      if (typeof script !== "string") return false;
      const command = script.trim();
      const run = runEntry.exec(command);
      if (run) return Object.hasOwn(entries, run[1]);
      return (
        !developmentScript.test(name) &&
        !developmentCommand.test(command) &&
        !sourceScript.test(command)
      );
    }),
  );
  return { ...production, start: "stack start", worker: "stack worker" };
}

/** Recreate installed package identities and cycles with relative links, independent of Bun's linker. */
export async function packageStandalone(
  manifest: string,
  {
    migrations,
    full,
    startupScripts,
    strict,
    browserRoots,
  }: {
    migrations: boolean;
    full: boolean;
    startupScripts: boolean;
    strict?: boolean;
    browserRoots?: Set<string>;
  },
) {
  const started = performance.now();
  const { config }: { config: StackConfig } = JSON.parse(manifest);
  const root = resolve("dist/standalone");
  const app = manifestAt(process.cwd());
  const stack = installedPackage(process.cwd(), "@prinpo/stack");
  if (!app.dependencies?.["@prinpo/stack"] || !stack)
    throw new Error("Standalone builds require @prinpo/stack in dependencies. Run bun install.");
  const fallbacks: string[] = [];
  const scripts = deploymentScripts(app.scripts ?? {}, config, startupScripts, fallbacks);
  const files = ["package.json", "bunfig.toml", "dist/manifest.json"];
  const workspaces: string[] = [];
  const additional = new Set(config.standalone?.dependencies);
  const stackManifest = manifestAt(stack);
  const programs: string[] = [];
  let selected: Set<string> | undefined;
  const copies = new Map<string, string>();
  const peers: Array<{ source: string; at: string }> = [];
  function install(from: string, destination: string, runtime = false) {
    const pkg = from === process.cwd() ? app : manifestAt(from);
    const required = new Set(Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies }));
    if (from === process.cwd()) for (const name of additional) required.add(name);
    const names = new Set([...Object.keys(pkg.peerDependencies ?? {}), ...required]);
    if (
      !runtime &&
      (from === process.cwd() ||
        !from.includes(sep + "node_modules" + sep) ||
        names.has("@prinpo/stack"))
    ) {
      if (pkg.imports) fallbacks.push(`package import map in ${pkg.name ?? "package.json"}`);
      if (from !== process.cwd()) programs.push(destination);
    }
    for (const name of names) {
      if (from === stack && (stackTools.has(name) || (name === "drizzle-kit" && !migrations)))
        continue;
      if (from === stack && selected && !selected.has(name) && required.has(name)) continue;
      // OpenAPI uses the compiler only for opt-in source declaration generation.
      const optionalCompiler =
        runtime &&
        selected &&
        !selected.has("typescript") &&
        pkg.name === "@elysia/openapi" &&
        pkg.version === stackManifest.dependencies?.["@elysia/openapi"] &&
        name === "typescript";
      const source = installedPackage(from, name);
      if (!source) {
        if (from === process.cwd() && additional.has(name))
          throw new Error(`Missing standalone dependency ${name}. Run bun install.`);
        if (pkg.dependencies?.[name] && !pkg.optionalDependencies?.[name])
          throw new Error(`Missing production dependency ${name} of ${pkg.name}. Run bun install.`);
        continue;
      }
      if (!runtime && source === stack && name !== "@prinpo/stack")
        fallbacks.push(`Stack package alias "${name}"`);
      const at = join(destination, "node_modules", name);
      if (!required.has(name) && (optionalCompiler || pkg.peerDependenciesMeta?.[name]?.optional)) {
        peers.push({ source, at });
        continue;
      }
      let target = copies.get(source);
      if (!target) {
        target = join(root, "node_modules/.stack", String(copies.size), "node_modules", name);
        copies.set(source, target);
        const local = !source.includes(sep + "node_modules" + sep);
        const pinned =
          runtime &&
          selected &&
          !local &&
          stackManifest.dependencies?.[name] &&
          installedPackage(stack!, name) === source &&
          manifestAt(source).version === stackManifest.dependencies[name];
        if (local && source !== stack) workspaces.push(relative(root, target));
        copy(source, target, { local, runtimePackage: pinned ? name : undefined });
        if (source !== stack) install(source, target, runtime);
      }
      link(target, at);
    }
  }
  mkdirSync(join(root, "dist"), { recursive: true });
  for (const name of ["client", "server", "database"]) {
    const dir = join("dist", name);
    if (existsSync(dir)) {
      copy(dir, join(root, dir), { files });
      if (name !== "client") programs.push(join(root, dir));
    }
  }
  for (const side of ["client", "server"]) {
    const path = join("env", side, ".env.schema");
    if (existsSync(path)) copy(path, join(root, path), { files });
  }
  // Finish the application's entire production graph first. Shared packages
  // keep their original contents even if Stack could use a smaller subset.
  install(process.cwd(), root);
  const traceStarted = performance.now();
  const graph = !full || browserRoots?.size ? importGraph(programs) : [];
  if (!full) {
    const traced = await stackDependencies(stack, graph, migrations, fallbacks);
    if (fallbacks.length) {
      const reasons = fallbacks.join("; ");
      if (strict) throw new Error(`Standalone strict tracing failed: ${reasons}.`);
      console.warn(`Standalone: keeping all Stack runtime dependencies for ${reasons}.`);
    } else selected = traced;
  }
  const browserCandidates = new Set<string>();
  if (browserRoots?.size && !fallbacks.length) {
    for (const name of Object.keys(app.dependencies ?? {})) {
      if (name === "@prinpo/stack" || additional.has(name)) continue;
      const source = installedPackage(process.cwd(), name);
      if (!source || !browserRoots.has(source)) continue;
      if (Object.values(scripts).some((command) => command.includes(name))) continue;
      if (
        graph.some((edge) => {
          if ("reason" in edge) return matchesPackage(edge.prefix, name);
          const id = edge.id.split(/[?#]/, 1)[0];
          return id === name || id.startsWith(name + "/");
        })
      )
        continue;
      browserCandidates.add(name);
    }
  }
  const traceMs = performance.now() - traceStarted;
  install(stack, copies.get(stack)!, true);
  // Mirror the production subset of Bun's hoisted fallback. Some packages
  // rely on a dependency supplied by a peer.
  for (const [source, target] of copies) {
    const name = manifestAt(source).name;
    if (!name) continue;
    const store = source.indexOf(sep + "node_modules" + sep + ".bun" + sep);
    const parent = store < 0 ? process.cwd() : join(source.slice(0, store), "node_modules/.bun");
    const fallback = join(root, "node_modules/.stack/node_modules", name);
    if (installedPackage(parent, name) === source && !existsSync(fallback)) link(target, fallback);
  }
  for (const { source, at } of peers) {
    const target = copies.get(source);
    if (target) link(target, at);
  }
  link(
    join(root, "node_modules/@prinpo/stack/src/cli/main.ts"),
    join(root, "node_modules/.bin/stack"),
  );
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify(
      {
        ...app,
        devDependencies: undefined,
        devEngines: undefined,
        patchedDependencies: undefined,
        trustedDependencies: undefined,
        catalog: undefined,
        overrides: undefined,
        workspaces: undefined,
        scripts,
      },
      null,
      2,
    ),
  );
  writeFileSync(join(root, "bunfig.toml"), 'env = false\n[install]\nauto = "disable"\n');
  writeFileSync(join(root, "dist/manifest.json"), manifest);
  writeFileSync(
    join(root, ".stack-inventory.json"),
    JSON.stringify({ files: files.sort(), workspaces: workspaces.sort() }) + "\n",
  );
  return {
    browserCandidates,
    fallbacks: full ? [] : fallbacks,
    packages: copies.size,
    traceMs,
    copyMs: performance.now() - started - traceMs,
  };
}
