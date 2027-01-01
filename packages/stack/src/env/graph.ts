import { statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { internal } from "varlock";

import { generatedEnvDirectory } from "../project-layout";
import { stackAccessor } from "./accessors";
import { originalEnvironment } from "./environment";

export type Graph = Awaited<ReturnType<typeof internal.loadEnvGraph>>;
const typeScriptGenerators = ["generateTsTypes", "generateTypes"];

async function loadGraph(paths: string[], values: NodeJS.ProcessEnv, profile?: string) {
  const selected = profile ?? values.APP_ENV ?? values.NODE_ENV ?? "development";
  const entry = paths[paths.length - 1];
  const graph = await internal.loadEnvGraph({
    basePath: statSync(entry).isDirectory() ? entry : dirname(entry),
    entryFilePaths: paths,
    overrideValues: profile ? { ...values, APP_ENV: profile } : values,
    processEnvOverride: values,
    currentEnvFallback: selected,
  });
  internal.checkForSchemaErrors(graph);
  return graph;
}

/** Inspect literal generator arguments without resolving environment values or writing files. */
function validateCodegenPaths(graph: Graph, root: string, explicitCodegen = false) {
  const outputs: string[] = [];
  const allowed = resolve(root, generatedEnvDirectory);
  for (const name of Object.keys(graph.codeGeneratorsRegistry)) {
    for (const decorator of graph.getRootDecFns(name)) {
      const args = decorator.decValueResolver?.objArgs;
      if (decorator.dataSource.isImport) {
        const imported = args?.executeWhenImported;
        if (imported && !imported.isStatic)
          throw new Error("Environment code generation settings must be literal.");
        if (!imported?.staticValue) continue;
      }
      const path = args?.path;
      if (!path?.isStatic || typeof path.staticValue !== "string")
        throw new Error(
          `Environment code generation path must be a literal file inside ${generatedEnvDirectory}/.`,
        );
      const source = decorator.dataSource;
      const sourceDir =
        "fullPath" in source && typeof source.fullPath === "string"
          ? dirname(source.fullPath)
          : process.cwd();
      const output = resolve(sourceDir, path.staticValue);
      const destination = relative(allowed, output);
      if (
        !destination ||
        destination === ".." ||
        destination.startsWith(`..${sep}`) ||
        isAbsolute(destination)
      )
        throw new Error(
          `Generated environment files must be inside ${generatedEnvDirectory}/. Update @${name}(path=...) before continuing.`,
        );
      if (
        typeScriptGenerators.includes(name) &&
        args?.exposeEnv?.staticValue === "local" &&
        (explicitCodegen || args.auto?.staticValue !== false)
      )
        outputs.push(output);
    }
  }
  return outputs;
}

export async function graphAt(
  paths: string[],
  values: NodeJS.ProcessEnv,
  profile?: string,
  root = process.cwd(),
): Promise<Graph> {
  const graph = await loadGraph(paths, values, profile);
  validateCodegenPaths(graph, root);
  return graph;
}

/** Validate every destination and return only the accessors this command can generate. */
export async function preflightCodegen(
  paths: string[],
  profile?: string,
  explicitCodegen = false,
  root = process.cwd(),
) {
  const graph = await loadGraph(paths, originalEnvironment(), profile);
  return validateCodegenPaths(graph, root, explicitCodegen);
}

export async function generateEnvFiles(graph: Graph) {
  // Adapt this graph before Varlock compares output. Rewriting files after
  // every Vite config load would trigger spurious HMR and worker restarts.
  for (const name of typeScriptGenerators) {
    const generator = graph.codeGeneratorsRegistry[name];
    graph.codeGeneratorsRegistry[name] = {
      ...generator,
      generate: async (context) => stackAccessor(await generator.generate(context)),
    };
  }
  await graph.runCodeGeneratorsIfNeeded();
}
