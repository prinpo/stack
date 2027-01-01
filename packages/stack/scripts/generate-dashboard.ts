import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

// Build directly into the requested tree so packing never mutates the checkout.
export async function generateDashboard(outdir: string) {
  const target = join(outdir, "dashboard");
  await rm(target, { recursive: true, force: true });
  await Bun.$`bun --no-env-file build.ts --embed ${target}`.cwd(
    resolve(root, "../workers-dashboard"),
  );
}

if (import.meta.main) await generateDashboard(resolve(root, "src/generated"));
