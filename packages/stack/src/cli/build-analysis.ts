import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { type Manifest, manifestAt } from "./workspace";

export { buildInputs } from "./build-inputs";

const units: Record<string, number> = {
  b: 1,
  kb: 1000,
  mb: 1000 ** 2,
  gb: 1000 ** 3,
  kib: 1024,
  mib: 1024 ** 2,
  gib: 1024 ** 3,
};

export function parseBudget(value: string): number {
  const match = /^(\d+(?:\.\d+)?)\s*([kmg]i?b|b)?$/i.exec(value.trim());
  if (match) {
    const unit = match[2]?.toLowerCase() ?? "b";
    const bytes = Math.round(Number(match[1]) * units[unit]);
    if (Number.isSafeInteger(bytes) && bytes > 0) return bytes;
  }
  throw new Error("Expected a positive size in bytes, kB, MB, GB, KiB, MiB or GiB (e.g. 150MB).");
}

function measure(directory: string) {
  let bytes = 0;
  let sourceMapBytes = 0;
  let declarationBytes = 0;
  function walk(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (dir !== directory || entry.name !== "node_modules") walk(file);
      } else if (entry.isFile()) {
        const size = statSync(file).size;
        bytes += size;
        if (entry.name.endsWith(".map")) sourceMapBytes += size;
        if (/\.d\.[cm]?ts$/.test(entry.name)) declarationBytes += size;
      }
    }
  }
  walk(directory);
  return { bytes, sourceMapBytes, declarationBytes };
}

function kind(pkg: Manifest, name: string) {
  if (Object.hasOwn(pkg.optionalDependencies ?? {}, name)) return "optional dependency";
  if (Object.hasOwn(pkg.dependencies ?? {}, name)) return "dependency";
  if (Object.hasOwn(pkg.peerDependencies ?? {}, name))
    return pkg.peerDependenciesMeta?.[name]?.optional ? "optional peer" : "peer";
  return "additional dependency";
}

// Read the links the packager actually installed. The original manifests can
// still list tools and unused Stack dependencies that weren't shipped.
function links(root: string, dir: string, pkg: Manifest) {
  const modules = join(dir, "node_modules");
  if (!existsSync(modules)) return [];
  const names = readdirSync(modules)
    .filter((name) => !name.startsWith("."))
    .flatMap((name) =>
      name.startsWith("@")
        ? readdirSync(join(modules, name)).map((child) => name + "/" + child)
        : [name],
    );
  return names.sort().map((name) => {
    const path = relative(root, realpathSync(join(modules, name)));
    if (!path.startsWith("node_modules" + sep))
      throw new Error(`Standalone dependency outside node_modules: ${name}`);
    return { name, kind: kind(pkg, name), path };
  });
}

function describe(root: string, path: string, alias: string) {
  const dir = join(root, path);
  const pkg = manifestAt(dir);
  return {
    path,
    name: pkg.name ?? alias,
    version: pkg.version ?? null,
    ...measure(dir),
    dependencies: links(root, dir, pkg),
    owners: [] as string[],
    inclusionPaths: [] as string[][],
  };
}

export async function analyzeStandalone(
  directory: string,
  browserCandidates = new Set<string>(),
  runtimePackages: string[] = [],
) {
  const root = realpathSync(directory);
  const app = manifestAt(root);
  const direct = links(root, root, app);
  const installed = new Map<string, ReturnType<typeof describe>>();
  const retained = new Set(runtimePackages);
  // One breadth-first walk per direct dependency gives a shortest inclusion
  // path from each owner, even for cyclic graphs and multiple aliases.
  for (const owner of direct) {
    const pending = [{ edge: owner, path: [owner.name] }];
    const visited = new Set<string>();
    for (const { edge, path } of pending) {
      if (visited.has(edge.path)) continue;
      visited.add(edge.path);
      const pkg = installed.get(edge.path) ?? describe(root, edge.path, edge.name);
      installed.set(edge.path, pkg);
      pkg.owners.push(owner.name);
      pkg.inclusionPaths.push(path);
      for (const dependency of pkg.dependencies) {
        // The packager links optional peers only when another dependency
        // already includes them. Keep the link visible without assigning ownership.
        if (dependency.kind === "optional peer") retained.add(dependency.path);
        else pending.push({ edge: dependency, path: [...path, dependency.name] });
      }
    }
  }

  const packages = [...installed.values()].sort((a, b) => b.bytes - a.bytes);
  const versions = new Map<string, Set<string>>();
  const exclusive = new Map(direct.map(({ name }) => [name, 0]));
  let sharedBytes = 0;
  let dependencyBytes = 0;
  let sourceMapBytes = 0;
  let declarationBytes = 0;
  for (const pkg of packages) {
    dependencyBytes += pkg.bytes;
    sourceMapBytes += pkg.sourceMapBytes;
    declarationBytes += pkg.declarationBytes;
    const [owner] = pkg.owners;
    if (pkg.owners.length > 1) sharedBytes += pkg.bytes;
    else exclusive.set(owner, exclusive.get(owner)! + pkg.bytes);
    if (pkg.version) {
      const found = versions.get(pkg.name) ?? new Set<string>();
      found.add(pkg.version);
      versions.set(pkg.name, found);
    }
  }
  const application = measure(root);
  return {
    bytes: application.bytes + dependencyBytes,
    application,
    dependencyBytes,
    sourceMapBytes,
    declarationBytes,
    sharedBytes,
    directDependencies: direct.map((edge) => ({
      ...edge,
      exclusiveBytes: exclusive.get(edge.name)!,
    })),
    duplicateVersions: [...versions]
      .filter(([, values]) => values.size > 1)
      .map(([name, values]) => ({ name, versions: [...values].sort() })),
    browserOnlyCandidates: direct
      .filter(
        (edge) =>
          edge.kind === "dependency" &&
          installed.get(edge.path)!.owners.length === 1 &&
          browserCandidates.has(edge.name) &&
          !retained.has(edge.path),
      )
      .map(({ name }) => name),
    packages,
  };
}

export function printAnalysis(report: Awaited<ReturnType<typeof analyzeStandalone>>) {
  const size = (bytes: number) => bytes.toLocaleString("en-US") + " B";
  console.log("\nStandalone dependency analysis");
  console.log(`  Application files  ${size(report.application.bytes)}`);
  console.log(`  Dependencies       ${size(report.dependencyBytes)}`);
  console.log(`    Shared           ${size(report.sharedBytes)}`);
  for (const { name, kind, exclusiveBytes } of report.directDependencies)
    console.log(`    ${name} (${kind})  ${size(exclusiveBytes)} exclusive`);
  console.log(`  Total              ${size(report.bytes)}`);
  console.log(
    `  Dependencies include ${size(report.sourceMapBytes)} of source maps and ${size(report.declarationBytes)} of declarations.`,
  );
  console.log("\nInstalled packages by size and inclusion path");
  for (const pkg of report.packages) {
    console.log(`  ${pkg.name}@${pkg.version ?? "local"}  ${size(pkg.bytes)}`);
    for (const path of pkg.inclusionPaths) console.log(`    ${path.join(" → ")}`);
  }
  for (const { name, versions } of report.duplicateVersions)
    console.log(`  Duplicate versions of ${name}: ${versions.join(", ")}`);
  if (report.browserOnlyCandidates.length)
    console.log(
      `  Possible browser-only dependencies: ${report.browserOnlyCandidates.join(", ")}. Check dynamic imports and startup scripts before moving to devDependencies.`,
    );
}
