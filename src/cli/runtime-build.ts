import { createPathsMatcher, getTsconfig } from "get-tsconfig";
import { readdirSync } from "node:fs";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import type { StackConfig } from "../config/schema";

import { runtimeFile, safeAssetPath, safeServerPath } from "../runtime-files";
import { runtimeImports } from "./import-graph";
import { isFile, outputs } from "./project";
import { runtimeInputs as initialGraph, moduleGraph } from "./runtime-graph";

/** Supplement Bun's graph with local imports such as const id = "./plugin"; await import(id). */
export const runtimeInputs: typeof initialGraph = async (backend, worker, mode, standalone) => {
  const graph = await initialGraph(backend, worker, mode, standalone);
  if (mode !== "production") return graph;
  const { files, inputs } = graph;
  let added = [...files];
  while (added.length) {
    const pending = new Set<string>();
    for (const file of added) {
      if (!/\.[cm]?[jt]sx?$/.test(file) || !safeServerPath(relative(process.cwd(), file))) continue;
      const imports = new Set<string>();
      try {
        runtimeImports(file, imports);
      } catch {
        // Keep Bun's graph for syntax unsupported by the optional Babel scanner.
        continue;
      }
      for (const id of imports) {
        if (!/^\.\.?\//.test(id)) continue;
        const path = id.split(/[?#]/, 1)[0];
        const source = resolve(dirname(file), path);
        if (files.has(source)) continue;
        const target = isFile(source) ? source : Bun.resolveSync(path, dirname(file));
        if (!files.has(target)) pending.add(runtimeFile(relative(process.cwd(), target)));
      }
    }
    if (!pending.size) break;
    const next = await moduleGraph([...pending], "production");
    Object.assign(inputs, next.inputs);
    added = [...next.files].filter((file) => !files.has(file));
    for (const file of added) files.add(file);
  }
  return graph;
};

// Match names ourselves so the filesystem never follows a glob's symlinked prefix.
function includeAssets(files: Set<string>, pattern: string) {
  const glob = new Bun.Glob(pattern);
  const prefix = pattern.split(/[*?{[]/, 1)[0];
  const depth = pattern.includes("**") ? Infinity : pattern.split("/").length;
  let matched = false;
  function visit(directory: string, level: number) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (!path.startsWith(prefix) && !prefix.startsWith(path + "/")) continue;
      if (entry.isDirectory()) {
        if (level < depth && safeServerPath(path)) visit(path, level + 1);
        continue;
      }
      if (entry.isSymbolicLink() && prefix.startsWith(path + "/"))
        throw new Error(`Symlink in runtime asset path: ${path}`);
      if (!glob.match(path)) continue;
      if (!safeAssetPath(path)) throw new Error(`Unsafe runtime asset: ${path}`);
      files.add(resolve(path));
      matched = true;
    }
  }
  visit(".", 1);
  if (!matched) throw new Error(`No files matched standalone.assets pattern: ${pattern}`);
}

/** Preserve module URLs and application-relative private asset paths. */
export async function buildRuntime(
  backend: boolean,
  worker: boolean,
  standalone?: StackConfig["standalone"],
) {
  const { files, inputs } = await runtimeInputs(backend, worker, "production", standalone);
  for (const pattern of standalone?.assets ?? []) includeAssets(files, pattern);
  await Promise.all(
    Array.from(files, async (input) => {
      const path = relative(process.cwd(), input);
      if (isAbsolute(path) || path === ".." || path.startsWith("../")) {
        const importer = Object.keys(inputs).find((source) =>
          inputs[source].imports.some((edge) => edge.path === path),
        );
        throw new Error(
          `Runtime import outside the application: ${path} (imported by ${importer ?? "runtime entry"}). Move it inside the application or use a workspace package.`,
        );
      }
      if (!safeServerPath(path)) throw new Error(`Unsafe runtime input: ${path}`);
      const source = runtimeFile(path);
      const target = join(outputs.server, path);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(source, target);
    }),
  );
  if (backend)
    await writeFile(
      outputs.entry,
      'import "@prinpo/stack/browser-log/built";\nprocess.env._STACK_DATABASE_BUILT = "1";\nawait import("./src/server/index.ts");\n',
    );
  if (!isFile("tsconfig.json")) return;
  const source = getTsconfig(resolve("tsconfig.json"));
  if (!source) return;
  const options = source.config.compilerOptions ?? {};
  const matcher = createPathsMatcher(source);
  const relocate = (path: string) => {
    const local = relative(process.cwd(), path);
    if (local === ".." || local.startsWith("../") || isAbsolute(local))
      throw new Error(`Runtime resolution target must be inside the application: ${path}`);
    return `./${local}`;
  };
  const baseUrl = options.baseUrl ? resolve(dirname(source.path), options.baseUrl) : process.cwd();
  const paths = Object.fromEntries(
    Object.keys(options.paths ?? {}).map((alias) => [
      alias,
      (matcher?.(alias) ?? []).map((path) => {
        relocate(path);
        return `./${relative(baseUrl, path)}`;
      }),
    ]),
  );
  await writeFile(
    `${outputs.server}/tsconfig.json`,
    JSON.stringify({
      compilerOptions: {
        ...options,
        baseUrl: options.baseUrl ? relocate(resolve(dirname(source.path), options.baseUrl)) : ".",
        paths,
      },
    }) + "\n",
  );
}
