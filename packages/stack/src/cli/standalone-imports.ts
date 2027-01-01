import { join, relative } from "node:path";

import { type ImportGraph, matchesPackage } from "./import-graph";

const stackPrefix = "@prinpo/stack/";

/** Trace Stack's own installed entry points only. Never bundle or prune an app package. */
export async function stackDependencies(
  stack: string,
  graph: ImportGraph,
  migrations: boolean,
  fallbacks?: string[],
) {
  const reasons = fallbacks ?? [];
  const entries = new Set<string>(["@prinpo/stack/env/defaults", "@prinpo/stack/package.json"]);
  const entrypoints = [join(stack, "src/cli/main.ts"), join(stack, "src/start-frontend.ts")];
  let compiler = false;
  for (const edge of graph) {
    if ("reason" in edge) {
      if (matchesPackage(edge.prefix, "@prinpo/stack"))
        reasons.push(
          `${edge.location}: ${edge.reason}${edge.prefix === undefined ? "" : " could select an unknown Stack entry"}`,
        );
      continue;
    }
    const entry = edge.id.split(/[?#]/, 1)[0];
    if (entry === "@prinpo/stack/openapi" && edge.compiler) compiler = true;
    if (!entry.startsWith(stackPrefix) || entries.has(entry)) continue;
    try {
      entrypoints.push(Bun.resolveSync(entry, stack));
      entries.add(entry);
    } catch {
      reasons.push(`${edge.location}: unable to resolve ${entry}`);
    }
  }

  if (!reasons.length) {
    try {
      const dependencies = await trace(stack, entrypoints, compiler, migrations, reasons);
      if (dependencies) return dependencies;
    } catch (error) {
      // Resolution and bundling are an optimization. A working Bun program can
      // use a loader or resolution mode that the bundler doesn't support.
      reasons.push(
        `unable to trace Stack imports: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (!fallbacks)
    for (const reason of reasons)
      console.warn(`Standalone: keeping all Stack runtime dependencies for ${reason}.`);
}

async function trace(
  stack: string,
  entrypoints: string[],
  compiler: boolean,
  migrations: boolean,
  reasons: string[],
) {
  const runtimeCommands = new Set(["./lifecycle", "./worker", "./run", "./preflight", "./jobs"]);
  const result = await Bun.build({
    entrypoints,
    target: "bun",
    packages: "external",
    define: { "process.env.NODE_ENV": '"production"' },
    metafile: true,
    throw: false,
    // A public Block may use another public Stack entry by package name.
    plugins: [
      {
        name: "stack-runtime-imports",
        setup(build) {
          // Follow the production command dispatch without walking development
          // commands, workspace development or the source-only dashboard.
          build.onResolve({ filter: /^\.\// }, ({ path, importer, kind }) => {
            if (kind !== "dynamic-import") return;
            if (
              (importer === join(stack, "src/cli/main.ts") && !runtimeCommands.has(path)) ||
              path.startsWith("./jobs-dashboard/") ||
              path === "./workspace-dev" ||
              path === "./import-graph"
            )
              return { path, external: true };
          });
          build.onResolve({ filter: /^@prinpo\/stack\// }, ({ path }) => ({
            path: Bun.resolveSync(path, stack),
          }));
        },
      },
    ],
  });
  if (!result.success) {
    for (const { message, position } of result.logs) {
      // Bun reports one-based columns, Babel reports zero-based columns.
      const at = position
        ? `${relative(process.cwd(), position.file)}:${position.line}:${position.column}: `
        : "";
      reasons.push(`${at}unable to trace Stack imports: ${message}`);
    }
    if (!result.logs.length) reasons.push("unable to trace Stack imports: Bun build failed");
    return;
  }
  const dependencies = new Set(migrations ? ["drizzle-kit", "drizzle-orm"] : []);
  for (const input of Object.values(result.metafile!.inputs)) {
    for (const edge of input.imports) {
      if (edge.external && !edge.path.startsWith("."))
        dependencies.add(
          edge.path
            .split("/")
            .slice(0, edge.path.startsWith("@") ? 2 : 1)
            .join("/"),
        );
    }
  }
  // The native Drizzle adapter has an optional ORM peer.
  if (dependencies.has("@better-auth/drizzle-adapter")) dependencies.add("drizzle-orm");
  if (compiler) dependencies.add("typescript");
  return dependencies;
}
