import { dependencies, version } from "../../../package.json";
import { type Manifest, type Workspace, manifestAt, workspaceMembers } from "../workspace";
import toolchain from "./toolchain.json";

export function bunVersionIssue(pkg: Manifest) {
  const manager = pkg.devEngines?.packageManager;
  const bun = manager?.version ?? pkg.packageManager?.match(/^bun@([^+]+)/)?.[1];
  if (bun && (!manager?.name || manager.name === "bun") && Bun.semver.order(bun, toolchain.bun) < 0)
    return `Workspace Bun ${bun} is older than ${toolchain.bun}.`;
}

export function acceptsPin(key: string, pin: string, range: string) {
  if (pin === range) return true;
  if (key === "@prinpo/stack" || pin.startsWith("npm:") || range.startsWith("npm:")) return false;
  return Bun.semver.satisfies(pin.replace(/^[~^]/, ""), range);
}

export type AppKind = "frontend" | "backend" | "fullstack";

export function projectDependencies(name: string, kind: AppKind, workspace?: Workspace) {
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
  if (workspace) {
    if (workspaceMembers(workspace).some((pkg) => pkg.name === name))
      throw new Error(`Workspace package already exists: ${name}`);
    const root = manifestAt(workspace.root);
    const issue = bunVersionIssue(root);
    if (issue) throw new Error(issue);
    for (const entries of [runtime, tools]) {
      for (const [key, pin] of Object.entries(entries)) {
        const catalog = workspace.catalog[key];
        const override = root.overrides?.[key];
        if (override === "catalog:" && !catalog)
          throw new Error(`Missing workspace catalog entry for ${key}.`);
        for (const range of [catalog, override === "catalog:" ? catalog : override]) {
          if (range && !acceptsPin(key, pin, range))
            throw new Error(
              `Incompatible workspace version for ${key}: ${range}. Stack expects ${pin}.`,
            );
        }
        if (catalog) entries[key] = "catalog:";
      }
    }
  }
  return { dependencies: runtime, devDependencies: tools };
}
