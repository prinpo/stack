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
  if (bun && (!manager?.name || manager.name === "bun") && Bun.semver.order(bun, toolchain.bun) < 0)
    return {
      dep: "Bun",
      pin: ">=" + toolchain.bun,
      range: bun,
      message: `Workspace Bun ${bun} is older than ${toolchain.bun}.`,
    };
}

function acceptsPin(key: string, pin: string, range: string) {
  if (pin === range) return true;
  if (key === "@prinpo/stack" || pin.startsWith("npm:") || range.startsWith("npm:")) return false;
  return Bun.semver.satisfies(pin.replace(/^[~^]/, ""), range);
}

export type AppKind = "frontend" | "backend" | "fullstack";

export function workspacePolicy(workspace: Workspace) {
  const root = manifestAt(workspace.root);
  return { catalog: workspace.catalog, overrides: root.overrides, bunIssue: bunVersionIssue(root) };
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

function versionIssue(dep: string, pin: string, range?: string): DependencyIssue {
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
      if (override === "catalog:" && !catalog) issues.push(versionIssue(key, pin));
      for (const range of new Set([catalog, override === "catalog:" ? catalog : override])) {
        if (range && !acceptsPin(key, pin, range)) issues.push(versionIssue(key, pin, range));
      }
      if (catalog) entries[key] = "catalog:";
    }
  }
  return { pins, issues };
}

// The full-stack starter contains every supported tool and peer. Existing
// members opt in individually and may link local packages during development.
const testedPins = requirements(starterPins("fullstack"));

export function memberDependencyIssues(deps: Record<string, string>, policy: Policy) {
  const issues = [];
  for (const [dep, pin] of Object.entries(testedPins)) {
    if (!deps[dep]) continue;
    const declared = policy.overrides?.[dep] ?? deps[dep];
    const range = declared === "catalog:" ? policy.catalog[dep] : declared;
    if (
      !range ||
      (!range.startsWith("file:") &&
        !range.startsWith("workspace:") &&
        !acceptsPin(dep, pin, range))
    )
      issues.push(versionIssue(dep, pin, range));
  }
  return issues;
}

export function projectDependencies(name: string, kind: AppKind, workspace?: Workspace) {
  if (workspace && workspaceMembers(workspace).some((pkg) => pkg.name === name))
    throw new Error(`Workspace package already exists: ${name}`);
  const { pins, issues } = planStarter(kind, workspace && workspacePolicy(workspace));
  if (issues.length) throw new Error(issues[0].message);
  return pins;
}
