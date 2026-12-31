import type { StackConfig } from "../config/schema";

import { runtimeFile } from "../runtime-files";
import { workerEntry } from "./project";

/** Resolve local imports from all runtime entries using Bun's own resolver. */
export async function runtimeInputs(
  backend: boolean,
  worker: boolean,
  mode: "development" | "production",
  standalone?: StackConfig["standalone"],
) {
  const entrypoints = [
    ...(backend ? ["src/server/index.ts"] : []),
    ...(worker ? [workerEntry] : []),
    ...Object.values(standalone?.entries ?? {}),
  ];
  const roots = [...new Set(entrypoints)].map((path) => runtimeFile(path));
  return moduleGraph(roots, mode);
}

export async function moduleGraph(entrypoints: string[], mode: "development" | "production") {
  const files = new Set<string>();
  if (!entrypoints.length) {
    const inputs: Bun.BuildMetafile["inputs"] = {};
    return { files, inputs };
  }
  const result = await Bun.build({
    entrypoints,
    // Keep symlink components visible to the production file checks.
    preserveSymlinks: mode === "production",
    target: "bun",
    packages: "external",
    // Bun otherwise folds production-only imports out of the graph by default.
    define: { "process.env.NODE_ENV": JSON.stringify(mode) },
    metafile: true,
    throw: false,
    plugins: [
      {
        name: "stack-runtime-inputs",
        setup(build) {
          // We ship unbundled modules. A file removed by tree shaking can still
          // be imported at runtime, even when absent from the final metafile.
          build.onLoad({ filter: /.*/, namespace: "file" }, ({ path }) => {
            files.add(path);
          });
        },
      },
    ],
  });
  if (!result.success)
    throw new Error(
      result.logs
        .map((log) => {
          const location = log.position;
          return location ? `${location.file}:${location.line}: ${log.message}` : log.message;
        })
        .join("\n"),
    );
  return { files, inputs: result.metafile?.inputs ?? {} };
}
