import { existsSync } from "node:fs";

import {
  dependencyMessage,
  dependencyPolicy,
  ownedDependencyIssues,
  workspacePolicy,
} from "./init/dependencies";
import { manifestAt, workspaceRoot } from "./workspace";

export function applicationDependencies() {
  const manifest = existsSync("package.json") ? manifestAt(process.cwd()) : {};
  const workspace = workspaceRoot();
  const policy = workspace ? workspacePolicy(workspace) : dependencyPolicy(manifest);
  return { manifest, policy };
}

/** Check declarations only. Doctor must work before install and without network access. */
export function directDependencyIssues(): string[] {
  const { manifest, policy } = applicationDependencies();
  return ownedDependencyIssues(manifest, policy).map(
    (issue) =>
      `package.json: ${dependencyMessage(issue)}. Remove the conflicting declaration or override, or align it with Stack.`,
  );
}
