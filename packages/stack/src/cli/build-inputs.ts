import { readdirSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { readStackConfig } from "../config/load";
import { databaseConfig, inspectDatabase } from "../database/files";
import { isFile } from "../files";
import { safeAssetPath, safeRuntimePath } from "../runtime-files";
import { sourceImports } from "./import-graph";
import { workerEntry } from "./project";
import { runtimeInputs } from "./runtime-build";
import { dependenciesOf, manifestAt, workspaceMembers, workspaceRoot } from "./workspace";

const configuration =
  /^(?:package\.json|bun\.lockb?|bunfig\.toml|tsconfig(?:\..+)?\.json|.*\.config\.[\w.]+|\.bun-version)$/;
const verification =
  /(?:^|\/)(?:__tests__|tests?|e2e|test-utils|fixtures)(?:\/|$)|\.(?:spec|test)\.[cm]?[jt]sx?$/;
const envSchema = /^env\/(?:server|client)\/\.env\.schema$/;
const program = /\.[cm]?[jt]sx?$/;

function safeInput(file: string) {
  return safeRuntimePath(file) && !/(?:^|\/)(?:secrets?|credentials)(?:\/|\.|$)/i.test(file);
}

function inventoryFiles(dir: string, rootOnly = false) {
  const files: string[] = [];
  function visit(base: string) {
    for (const entry of readdirSync(join(dir, base), { withFileTypes: true })) {
      const file = join(base, entry.name);
      if (entry.isDirectory()) {
        if (
          !safeInput(file) ||
          ["dist", "coverage", ".cache", ".tanstack", ".stack-tests"].includes(entry.name)
        )
          continue;
        if (!base && rootOnly && !["scripts", "patches"].includes(file)) continue;
        visit(file);
      } else if (entry.isFile() && (safeInput(file) || envSchema.test(file))) files.push(file);
    }
  }
  visit("");
  return files.sort();
}

// Tests and config can import helpers outside the app. Follow static local
// imports without loading test modules or starting the tools.
function withLocalImports(root: string, files: Set<string>) {
  for (const file of files) {
    if (!program.test(file)) continue;
    const source = join(root, file);
    try {
      for (const id of sourceImports(source)) {
        if (!id.startsWith(".") || !safeInput(relative(root, resolve(dirname(source), id))))
          continue;
        try {
          const path = relative(root, realpathSync(Bun.resolveSync(id, dirname(source))));
          if (safeInput(path) && !path.split("/").includes("dist")) files.add(path);
        } catch {
          // A test fixture can reference a file created only at test time.
        }
      }
    } catch {
      // Preserve the input even when its syntax needs a custom loader.
    }
  }
  return [...files].sort();
}

/** Paths are relative to the workspace root, or to the app outside a workspace. */
export async function buildInputs() {
  const { config } = await readStackConfig();
  const cwd = process.cwd();
  const workspace = workspaceRoot();
  const root = workspace?.root ?? cwd;
  const members = workspace ? workspaceMembers(workspace) : [];
  const manifest = manifestAt(cwd);
  const extra = Object.fromEntries(
    (config.standalone?.dependencies ?? []).map((name) => [name, "*"]),
  );
  const app = {
    dir: cwd,
    name: manifest.name ?? ".",
    manifest: { ...manifest, dependencies: { ...manifest.dependencies, ...extra } },
  };
  const path = (file: string) => relative(root, resolve(file));
  const tests = new Set<string>();
  const build = new Set<string>();
  const application: string[] = [];
  const runtime = new Set<string>();
  const database = inspectDatabase(config.database);
  const assets: string[] = [];
  const patterns = (config.standalone?.assets ?? []).map((pattern) => new Bun.Glob(pattern));
  for (const dir of new Set([root, cwd])) {
    for (const file of inventoryFiles(dir, dir !== cwd)) {
      const input = relative(root, join(dir, file));
      if (dir === cwd && safeAssetPath(file) && patterns.some((pattern) => pattern.match(file)))
        assets.push(input);
      if (verification.test(file)) tests.add(input);
      else if (configuration.test(file) || /^(?:scripts|patches)\//.test(file)) build.add(input);
      else if (dir === cwd) {
        if (envSchema.test(file) || (database.enabled && file.startsWith(database.directory + "/")))
          runtime.add(input);
        else if (/^(?:src|public)\//.test(file) || program.test(file)) application.push(input);
      }
    }
  }
  const packages = dependenciesOf(
    app,
    members.filter((member) => member.dir !== cwd),
  ).map(({ name, dir }) => {
    const files = inventoryFiles(dir).map((file) => {
      const input = relative(root, join(dir, file));
      if (verification.test(file)) tests.add(input);
      return input;
    });
    return { name, directory: relative(root, dir), files };
  });
  const backend = isFile("src/server/index.ts");
  const worker = isFile(workerEntry);
  const { files: runtimeFiles } = await runtimeInputs(
    backend,
    worker,
    "production",
    config.standalone,
  );
  for (const file of runtimeFiles) {
    const input = path(file);
    if (safeInput(input)) runtime.add(input);
  }
  if (database.enabled) runtime.add(path(databaseConfig));
  return {
    directory: relative(root, cwd) || ".",
    application,
    workspace: packages,
    build: withLocalImports(root, build),
    runtime: [...runtime].sort(),
    assets,
    verification: withLocalImports(root, tests),
  };
}
