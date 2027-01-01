import { copyFile, cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import pkg from "./package.json";
const { devDependencies: _dev, scripts: _scripts, ...manifest } = pkg;

if (process.argv[2] !== manifest.version) throw new Error("Specify the version in package.json.");
await Bun.$`bun run build`;
const stage = await mkdtemp(join(tmpdir(), "workers-pack-"));
try {
  const archive = resolve("prinpo-workers-dashboard-" + manifest.version + ".tgz");
  await Bun.write(join(stage, "package.json"), JSON.stringify(manifest, null, 2));
  for (const file of ["README.md", "LICENSE"]) await copyFile(file, join(stage, file));
  await cp("dist", join(stage, "dist"), { recursive: true });
  await Bun.$`bun pm pack --ignore-scripts --filename ${archive}`.cwd(stage);
} finally {
  await rm(stage, { recursive: true, force: true });
}
