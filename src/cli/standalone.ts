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

function copy(source: string, target: string, local = false, runtimePackage?: string) {
  const roots = local ? localFiles(source) : undefined;
  const filter = (file: string) => {
    const name = basename(file);
    if (file === join(import.meta.dir, "jobs-dashboard")) return false;
    if (lstatSync(file).isSymbolicLink()) return false;
    if (
      name === "node_modules" ||
      name === ".git" ||
      name === ".npmrc" ||
      name === ".env" ||
      (name.startsWith(".env.") && name !== ".env.schema")
    )
      return false;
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

/** Recreate installed package identities and cycles with relative links, independent of Bun's linker. */
export async function packageStandalone(
  manifest: string,
  {
    migrations,
    full,
    startupScripts,
  }: { migrations: boolean; full: boolean; startupScripts: boolean },
) {
  const root = resolve("dist/standalone");
  const app = manifestAt(process.cwd());
  const stack = installedPackage(process.cwd(), "@prinpo/stack");
  if (!app.dependencies?.["@prinpo/stack"] || !stack)
    throw new Error("Standalone builds require @prinpo/stack in dependencies. Run bun install.");
  // Bun wraps "run start" and "run worker" with these shell commands.
  const hooks = ["prestart", "poststart", "preworker", "postworker"];
  let fallback =
    startupScripts || hooks.some((name) => app.scripts?.[name]) ? "startup scripts" : undefined;
  const stackManifest = manifestAt(stack);
  const programs: string[] = [];
  let selected: Set<string> | undefined;
  const copies = new Map<string, string>();
  const peers: Array<{ source: string; at: string }> = [];
  function install(from: string, destination: string, runtime = false) {
    const pkg = manifestAt(from);
    const required = { ...pkg.dependencies, ...pkg.optionalDependencies };
    const names = Object.keys({ ...pkg.peerDependencies, ...required });
    if (
      !runtime &&
      (from === process.cwd() ||
        !from.includes(sep + "node_modules" + sep) ||
        names.includes("@prinpo/stack"))
    ) {
      if (pkg.imports) fallback = "package import maps";
      if (from !== process.cwd()) programs.push(destination);
    }
    for (const name of names) {
      if (from === stack && (stackTools.has(name) || (name === "drizzle-kit" && !migrations)))
        continue;
      if (from === stack && selected && !selected.has(name) && Object.hasOwn(required, name))
        continue;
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
        if (pkg.dependencies?.[name] && !pkg.optionalDependencies?.[name])
          throw new Error(`Missing production dependency ${name} of ${pkg.name}. Run bun install.`);
        continue;
      }
      if (source === stack && name !== "@prinpo/stack") fallback = "a Stack package alias";
      const at = join(destination, "node_modules", name);
      if (
        !Object.hasOwn(required, name) &&
        (optionalCompiler || pkg.peerDependenciesMeta?.[name]?.optional)
      ) {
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
        copy(source, target, local, pinned ? name : undefined);
        if (source !== stack) install(source, target, runtime);
      }
      link(target, at);
    }
  }
  mkdirSync(join(root, "dist"), { recursive: true });
  for (const name of ["client", "server", "database"]) {
    const dir = join("dist", name);
    if (existsSync(dir)) {
      copy(dir, join(root, dir));
      if (name !== "client") programs.push(join(root, dir));
    }
  }
  for (const side of ["client", "server"]) {
    const path = join("env", side, ".env.schema");
    if (existsSync(path)) copy(path, join(root, path));
  }
  // Finish the application's entire production graph first. Shared packages
  // keep their original contents even if Stack could use a smaller subset.
  install(process.cwd(), root);
  if (!full) {
    if (fallback)
      console.warn(`Standalone: keeping all Stack runtime dependencies for ${fallback}.`);
    else selected = await stackDependencies(stack, programs, migrations);
  }
  install(stack, copies.get(stack)!, true);
  // Mirror the production subset of Bun's hoisted fallback. Some packages
  // (notably @elysiajs/static) rely on a dependency supplied by a peer.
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
        scripts: { ...app.scripts, start: "stack start", worker: "stack worker" },
      },
      null,
      2,
    ),
  );
  writeFileSync(join(root, "bunfig.toml"), 'env = false\n[install]\nauto = "disable"\n');
  writeFileSync(join(root, "dist/manifest.json"), manifest);
}
