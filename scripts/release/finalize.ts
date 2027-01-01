import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { command } from "./command";
import { normalVersion } from "./policy";

const directory = resolve(process.env.SOURCE_DIR ?? ".");
const version = process.env.RELEASE_VERSION?.trim() ?? "";
if (!normalVersion.test(version)) throw new Error("Finalization requires a plain released version");
if (command(["git", "status", "--porcelain", "--untracked-files=no"], directory))
  throw new Error("Finalization requires a clean checkout");

const member = "packages/stack";
const manifestFile = member + "/package.json";
async function readLock() {
  return Bun.JSONC.parse(await readFile(join(directory, "bun.lock"), "utf8")) as {
    workspaces: Record<string, { name: string; version?: string }>;
  };
}

async function finalize() {
  for (let attempt = 0; attempt < 5; attempt++) {
    command(["git", "fetch", "origin", "main"], directory);
    const base = command(["git", "rev-parse", "origin/main"], directory);
    command(["git", "checkout", "--detach", base], directory);
    const manifestPath = join(directory, manifestFile);
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const lock = await readLock();
    const recorded = lock.workspaces?.[member];
    if (
      manifest.name !== "@prinpo/stack" ||
      recorded?.name !== manifest.name ||
      recorded.version !== manifest.version
    )
      throw new Error("Stack manifest and bun.lock workspace disagree");
    if (!normalVersion.test(manifest.version)) throw new Error("Invalid recorded stable version");
    if (Bun.semver.order(manifest.version, version) >= 0) {
      console.log(`main already records ${manifest.version}; no version update needed`);
      return;
    }
    manifest.version = version;
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    // A frozen install can silently retain a stale workspace version.
    command(["bun", "install", "--lockfile-only", "--ignore-scripts"], directory);
    recorded.version = version;
    if (!isDeepStrictEqual(await readLock(), lock))
      throw new Error("Unexpected bun.lock changes outside the Stack workspace version");
    command(["git", "add", "--", manifestFile, "bun.lock"], directory);
    command(
      ["git", "-c", "commit.gpgsign=false", "commit", "-m", `chore(release): record v${version}`],
      directory,
    );
    // Check the actual commit, including any changes from hooks or formatter churn.
    const changes = command(["git", "diff", "--numstat", base, "HEAD"], directory);
    if (changes !== `1\t1\tbun.lock\n1\t1\t${manifestFile}`)
      throw new Error("Expected only the Stack manifest and bun.lock version lines to change");
    const push = spawnSync("git", ["push", "origin", "HEAD:main"], {
      cwd: directory,
      encoding: "utf8",
      timeout: 120_000,
    });
    if (push.status === 0) {
      console.log(`Recorded stable version ${version} on main`);
      return;
    }
    command(["git", "fetch", "origin", "main"], directory);
    if (command(["git", "rev-parse", "origin/main"], directory) === base)
      throw new Error(
        `Version bookkeeping push failed: ${push.error ?? push.stdout + push.stderr}`,
      );
    console.log("main advanced; reapplying the version update to its latest commit");
  }
  throw new Error("main kept advancing during finalization; rerun the failed finalization job");
}

await finalize();
