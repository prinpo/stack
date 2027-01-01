import { cp, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Model setup with install: false, outside the reach of the repository's node_modules. */
export async function releaseTools() {
  const root = await mkdtemp(join(tmpdir(), "stack-release-tools-"));
  await cp("scripts/release", join(root, "scripts/release"), { recursive: true });
  await cp("package.json", join(root, "package.json"));
  return root;
}
