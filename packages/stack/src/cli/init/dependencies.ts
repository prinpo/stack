import { dependencies, version } from "../../../package.json";
import {
  type Manifest,
  type Workspace,
  manifestAt,
  requirements,
  workspaceMembers,
} from "../workspace";
import toolchain from "./toolchain.json";

export interface DependencyIssue {
  dep: string;
  pin: string;
  range?: string;
  message: string;
}

function bunVersionIssue(pkg: Manifest): DependencyIssue | undefined {
  const manager = pkg.devEngines?.packageManager;
  const bun = manager?.version ?? pkg.packageManager?.match(/^bun@([^+]+)/)?.[1];
  if (
    bun &&
    (!manager?.name || manager.name === "bun") &&
    !Bun.semver.satisfies(bun, ">=" + toolchain.bun)
  )
    return {
      dep: "Bun",
      pin: ">=" + toolchain.bun,
      range: displayRange(bun),
      message: `Workspace Bun ${displayRange(bun)} does not meet the tested minimum of ${toolchain.bun}.`,
    };
}

function acceptsPin(key: string, pin: string, range: string) {
  if (pin === range) return true;
  if (key === "@prinpo/stack" || pin.startsWith("npm:") || range.startsWith("npm:")) return false;
  return Bun.semver.satisfies(pin.replace(/^[~^]/, ""), range);
}

export type AppKind = "frontend" | "backend" | "fullstack";

export function dependencyPolicy(root: Manifest) {
  type Catalogs = { catalogs?: Record<string, Record<string, string>> };
  const workspaces = Array.isArray(root.workspaces) ? undefined : root.workspaces;
  const catalog = root.catalog ?? workspaces?.catalog ?? {};
  const catalogs = (root as Catalogs).catalogs ?? (workspaces as Catalogs | undefined)?.catalogs;
  return { catalog, catalogs, overrides: root.overrides, bunIssue: bunVersionIssue(root) };
}

export function workspacePolicy(workspace: Workspace) {
  return dependencyPolicy(manifestAt(workspace.root));
}

type Policy = ReturnType<typeof workspacePolicy>;

function starterPins(kind: AppKind) {
  const ui = kind !== "backend";
  const runtime: Record<string, string> = { "@prinpo/stack": version };
  const tools: Record<string, string> = { ...toolchain };
  delete tools.bun;
  delete tools.react;
  delete tools["react-dom"];
  if (ui) {
    runtime.react = toolchain.react;
    runtime["react-dom"] = toolchain["react-dom"];
    // Isolated installs need Router's native module for the type augmentations.
    tools["@tanstack/react-router"] = dependencies["@tanstack/react-router"];
  } else {
    delete tools["@types/react"];
    delete tools["@types/react-dom"];
  }
  return { dependencies: runtime, devDependencies: tools };
}

// A git or tarball URL can contain credentials. Only print version expressions.
function displayRange(range: string) {
  return /^(?:npm:@voidzero-dev\/vite-plus-core@)?[\w.*+^~<>=| -]+$/.test(range)
    ? range
    : "non-version specifier";
}

function versionIssue(dep: string, pin: string, range?: string): DependencyIssue {
  if (range) range = displayRange(range);
  const message = range
    ? `Incompatible workspace version for ${dep}: ${range}. Stack expects ${pin}.`
    : `Missing workspace catalog entry for ${dep}.`;
  return { dep, pin, range, message };
}

/** A new starter adopts the default catalog, even when no existing member uses it. */
export function planStarter(kind: AppKind, policy?: Policy) {
  const pins = starterPins(kind);
  if (!policy) return { pins, issues: [] };
  const issues: DependencyIssue[] = [];
  if (policy.bunIssue) issues.push(policy.bunIssue);
  for (const entries of [pins.dependencies, pins.devDependencies]) {
    for (const [key, pin] of Object.entries(entries)) {
      const catalog = policy.catalog[key];
      const override = policy.overrides?.[key];
      const resolved = override && resolveRange(key, override, policy);
      if (override && !resolved) issues.push(versionIssue(key, pin));
      for (const range of new Set([catalog, resolved])) {
        if (range && !acceptsPin(key, pin, range)) issues.push(versionIssue(key, pin, range));
      }
      if (catalog) entries[key] = "catalog:";
    }
  }
  // Root overrides also replace transitive packages in every new Stack app.
  for (const issue of ownedDependencyIssues({}, policy))
    if (!(issue.dep in pins.devDependencies)) issues.push(issue);
  return { pins, issues };
}

function resolveRange(dep: string, value: string, policy: Policy) {
  if (typeof value !== "string") return "invalid version";
  if (value === "catalog:") return policy.catalog[dep];
  if (value.startsWith("catalog:")) return policy.catalogs?.[value.slice(8)]?.[dep];
  return value;
}

function linked(range: string) {
  return range.startsWith("file:") || range.startsWith("workspace:");
}

/** Root overrides affect Stack's own installation, even without a direct declaration. */
export function ownedDependencyIssues(manifest: Manifest, policy: Policy) {
  const issues: DependencyIssue[] = [];
  const declarations = [
    manifest.dependencies,
    manifest.devDependencies,
    manifest.peerDependencies,
    manifest.optionalDependencies,
  ];
  for (const [dep, pin] of Object.entries(dependencies)) {
    const ranges = new Set<string | undefined>();
    for (const entries of declarations) {
      if (entries?.[dep] === undefined) continue;
      const range = resolveRange(dep, entries[dep], policy);
      if (!range || !linked(range)) ranges.add(range);
    }
    const override = policy.overrides?.[dep];
    if (override !== undefined) ranges.add(resolveRange(dep, override, policy));
    for (const range of ranges)
      if (!range || !acceptsPin(dep, pin, range)) issues.push(versionIssue(dep, pin, range));
  }
  return issues;
}

// Existing members opt in to tools and peers individually and may link local packages.
const testedPins = requirements(starterPins("fullstack"));

export function memberDependencyIssues(manifest: Manifest, policy: Policy) {
  const deps = requirements(manifest);
  const issues = ownedDependencyIssues(manifest, policy);
  for (const [dep, pin] of Object.entries(testedPins)) {
    if (Object.hasOwn(dependencies, dep)) continue;
    const override = policy.overrides?.[dep];
    if (!deps[dep] && !(dep === "vite" && deps["vite-plus"] && override)) continue;
    const declared = deps[dep] && resolveRange(dep, deps[dep], policy);
    const effective = override === undefined ? declared : resolveRange(dep, override, policy);
    // Vite+ needs the alias in both the manifest and the install root's override.
    const ranges = new Set(dep === "vite" && deps[dep] ? [declared, effective] : [effective]);
    for (const range of ranges)
      if (!range || (!linked(range) && !acceptsPin(dep, pin, range)))
        issues.push(versionIssue(dep, pin, range));
  }
  return issues;
}

export function dependencyMessage({ dep, pin, range }: DependencyIssue) {
  return `expected ${dep} compatible with ${pin}, found ${range ?? "missing catalog entry"}`;
}

export function projectDependencies(name: string, kind: AppKind, workspace?: Workspace) {
  if (workspace && workspaceMembers(workspace).some((pkg) => pkg.name === name))
    throw new Error(`Workspace package already exists: ${name}`);
  const { pins, issues } = planStarter(kind, workspace && workspacePolicy(workspace));
  if (issues.length) throw new Error(issues[0].message);
  return pins;
}
