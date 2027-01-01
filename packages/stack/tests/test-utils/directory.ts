import { mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const stackRoot = fileURLToPath(new URL("../../", import.meta.url));
export const stackCli = join(stackRoot, "src/cli/main.ts");
const testRoot = join(stackRoot, "../../.stack-tests");

/** Keep the shared parent in place; callers clean up only their own fixture. */
export async function createTestDirectory(type?: string) {
  await mkdir(testRoot, { recursive: true });
  return mkdtemp(join(testRoot, type ? `.stack-test-${type}-` : ".stack-test-"));
}
