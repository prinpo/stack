import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

export interface Manifest {
  name?: string;
  version?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  exports?: unknown;
  imports?: unknown;
  main?: string;
  module?: string;
  files?: string[];
  peerDependencies?: Record<string, string>;
  catalog?: Record<string, string>;
  workspaces?: string[] | { packages?: string[]; catalog?: Record<string, string> };
  overrides?: Record<string, string>;
  packageManager?: string;
  devEngines?: { packageManager?: { name?: string; version?: string } };
}

export function manifestAt(directory: string): Manifest {
  return JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
}

export function workspaceRoot(directory = process.cwd()) {
  for (let root = process.cwd(); ; root = dirname(root)) {
    if (existsSync(join(root, "package.json"))) {
      const { workspaces, catalog: rootCatalog } = manifestAt(root);
      const patterns = Array.isArray(workspaces) ? workspaces : workspaces?.packages;
      if (patterns) {
        const path = relative(root, directory);
        const include: string[] = [];
        const exclude: string[] = [];
        for (const pattern of patterns) {
          const glob = pattern.replace(/^!/, "").replace(/^\.\//, "").replace(/\/$/, "");
          (pattern.startsWith("!") ? exclude : include).push(glob);
        }
        const matches = (glob: string) => new Bun.Glob(glob).match(path);
        if (path && (!include.some(matches) || exclude.some(matches))) return;
        const catalog = Array.isArray(workspaces) ? undefined : workspaces?.catalog;
        return { root, include, exclude, catalog: rootCatalog ?? catalog ?? {} };
      }
    }
    if (dirname(root) === root) return;
  }
}

export type Workspace = NonNullable<ReturnType<typeof workspaceRoot>>;
export interface Member {
  dir: string;
  name: string;
  manifest: Manifest;
}

export function workspaceMembers({ root, include, exclude }: Workspace) {
  const members: Member[] = [];
  const files = globSync(
    include.map((pattern) => pattern + "/package.json"),
    {
      cwd: root,
      exclude: [
        "**/node_modules/**",
        "**/dist/**",
        "**/.git/**",
        ...exclude.map((pattern) => pattern + "/package.json"),
      ],
    },
  );
  for (const file of [...new Set(files)].sort()) {
    const dir = resolve(root, dirname(file));
    if (dir === root || !relative(root, dir) || relative(root, dir).startsWith("..")) continue;
    const manifest = manifestAt(dir);
    members.push({ name: manifest.name ?? dirname(file), dir, manifest });
  }
  return members;
}

export function requirements(manifest: Manifest) {
  return {
    ...manifest.devDependencies,
    ...manifest.peerDependencies,
    ...manifest.optionalDependencies,
    ...manifest.dependencies,
  };
}

export function dependenciesOf(app: Member, members: Member[]) {
  const found = new Set<Member>([app]);
  const visit = (member: Member) => {
    for (const name of Object.keys(requirements(member.manifest))) {
      const target = members.find((m) => m.name === name);
      if (!target || found.has(target)) continue;
      found.add(target);
      visit(target);
    }
  };
  visit(app);
  found.delete(app);
  return [...found];
}

export function localDependencies() {
  const workspace = workspaceRoot();
  if (!workspace) return [];
  const members = workspaceMembers(workspace);
  const app = members.find((member) => member.dir === process.cwd());
  return app ? dependenciesOf(app, members) : [];
}
