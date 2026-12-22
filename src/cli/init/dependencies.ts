import { dependencies, version } from "../../../package.json";
import {
  type Manifest,
  type Workspace,
  manifestAt,
  requirements,
  workspaceMembers,
} from "../workspace";
import toolchain from "./toolchain.json";

function bunVersionIssue(pkg: Manifest) {
  const manager = pkg.devEngines?.packageManager;
  const bun = manager?.version ?? pkg.packageManager?.match(/^bun@([^+]+)/)?.[1];
  if (bun && (!manager?.name || manager.name === "bun") && Bun.semver.order(bun, toolchain.bun) < 0)
    return `Workspace Bun ${bun} is older than ${toolchain.bun}.`;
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

/** A new starter adopts the default catalog, even when no existing member uses it. */
export function planStarter(kind: AppKind, policy?: Policy) {
  const pins = starterPins(kind);
  if (!policy) return { pins, issues: [] };
  const issues = new Set<string>();
  if (policy.bunIssue) issues.add(policy.bunIssue);
  for (const entries of [pins.dependencies, pins.devDependencies]) {
    for (const [key, pin] of Object.entries(entries)) {
      const catalog = policy.catalog[key];
      const override = policy.overrides?.[key];
      if (override === "catalog:" && !catalog)
        issues.add(`Missing workspace catalog entry for ${key}.`);
      for (const range of [catalog, override === "catalog:" ? catalog : override]) {
        if (range && !acceptsPin(key, pin, range))
          issues.add(`Incompatible workspace version for ${key}: ${range}. Stack expects ${pin}.`);
      }
      if (catalog) entries[key] = "catalog:";
    }
  }
  return { pins, issues: [...issues] };
}

// The full-stack starter contains every supported tool and peer. Existing
// members opt in individually and may link local packages during development.
const testedPins = requirements(starterPins("fullstack"));

export function memberDependencyIssues(deps: Record<string, string>, policy: Policy) {
  const issues: string[] = [];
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
      issues.push(
        `expected ${dep} compatible with ${pin}, found ${range ?? "missing catalog entry"}`,
      );
  }
  return issues;
}

export function projectDependencies(name: string, kind: AppKind, workspace?: Workspace) {
  if (workspace && workspaceMembers(workspace).some((pkg) => pkg.name === name))
    throw new Error(`Workspace package already exists: ${name}`);
  const { pins, issues } = planStarter(kind, workspace && workspacePolicy(workspace));
  if (issues.length) throw new Error(issues[0]);
  return pins;
}
