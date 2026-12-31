import { parse } from "@babel/parser";
import { traverseFast } from "@babel/types";
import { readFileSync } from "node:fs";
import { join } from "node:path";

interface Imports {
  entries: Set<string>;
  compiler: boolean;
}

// Scan the shipped programs, including files added by build.post and modules
// that Bun would tree-shake. A computed package name can select any Block.
function collect(file: string, imports: Imports) {
  const tree = parse(readFileSync(file, "utf8"), {
    sourceType: "unambiguous",
    plugins: ["typescript", "jsx"],
    allowReturnOutsideFunction: true,
  });

  function add(value: string, mayGenerateTypes = true) {
    const entry = value.split(/[?#]/, 1)[0];
    if (entry.startsWith("@prinpo/stack/")) imports.entries.add(entry);
    if (entry === "@prinpo/stack/openapi" && mayGenerateTypes) imports.compiler = true;
  }
  return !traverseFast(tree, (node) => {
    switch (node.type) {
      case "ImportDeclaration":
        if (node.importKind !== "type") {
          // Only OpenAPI's native fromTypes helper needs the compiler peer.
          add(
            node.source.value,
            node.specifiers.some(
              (specifier) =>
                specifier.type === "ImportNamespaceSpecifier" ||
                (specifier.type === "ImportSpecifier" &&
                  (specifier.imported.type !== "Identifier" ||
                    specifier.imported.name === "fromTypes")),
            ),
          );
        }
        break;
      case "TSExternalModuleReference":
        add(node.expression.value);
        break;
      case "ExportNamedDeclaration":
      case "ExportAllDeclaration":
        if (node.source && node.exportKind !== "type") add(node.source.value);
        break;
      case "ImportExpression": {
        const { source } = node;
        if (source.type === "StringLiteral") add(source.value);
        else if (source.type === "TemplateLiteral") {
          const prefix = source.quasis[0].value.cooked;
          if (prefix == null) return traverseFast.stop;
          if (!source.expressions.length) add(prefix);
          else if (!/^\.\.?\//.test(prefix)) return traverseFast.stop;
        } else return traverseFast.stop;
        break;
      }
      case "Identifier":
        // CommonJS loaders can be passed around and called through aliases.
        if (["require", "createRequire", "eval", "Function"].includes(node.name))
          return traverseFast.stop;
    }
  });
}

/** Trace Stack's own installed entry points only. Never bundle or prune an app package. */
export async function stackDependencies(stack: string, directories: string[], migrations: boolean) {
  const imports: Imports = { entries: new Set(), compiler: false };
  const programs = new Bun.Glob("**/*.{js,jsx,ts,tsx,cjs,mjs,cts,mts}");
  for (const cwd of directories) {
    for (const file of programs.scanSync({ cwd, dot: true })) {
      if (/\.d\.[cm]?ts$/.test(file)) continue;
      try {
        if (collect(join(cwd, file), imports)) continue;
      } catch {
        // Bun also accepts syntax outside Babel's parser configuration.
      }
      console.warn(
        `Standalone: keeping all Stack runtime dependencies for untraced imports in ${file}.`,
      );
      return;
    }
  }

  try {
    return await trace(stack, imports, migrations);
  } catch {
    // Resolution and bundling are an optimization. A working Bun program can
    // use a loader or resolution mode that the bundler doesn't support.
    console.warn(
      "Standalone: unable to trace Stack imports. Keeping all Stack runtime dependencies.",
    );
    return;
  }
}

async function trace(stack: string, { entries, compiler }: Imports, migrations: boolean) {
  // The CLI dispatches commands by name and the frontend is a separate Bun
  // entry. Native Kit and its ORM peer are launched outside Bun's import graph.
  const entrypoints = ["cli/lifecycle.ts", "cli/worker.ts", "start-frontend.ts"].map((file) =>
    join(stack, "src", file),
  );
  for (const entry of entries) {
    if (entry === "@prinpo/stack/env/defaults" || entry === "@prinpo/stack/package.json") continue;
    entrypoints.push(Bun.resolveSync(entry, stack));
  }
  const result = await Bun.build({
    entrypoints,
    target: "bun",
    packages: "external",
    define: { "process.env.NODE_ENV": '"production"' },
    metafile: true,
    // A public Block may use another public Stack entry by package name.
    plugins: [
      {
        name: "stack-self-imports",
        setup(build) {
          build.onResolve({ filter: /^@prinpo\/stack\// }, ({ path }) => ({
            path: Bun.resolveSync(path, stack),
          }));
        },
      },
    ],
  });
  const dependencies = new Set(migrations ? ["drizzle-kit", "drizzle-orm"] : []);
  for (const input of Object.values(result.metafile!.inputs)) {
    for (const edge of input.imports) {
      if (edge.external)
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
