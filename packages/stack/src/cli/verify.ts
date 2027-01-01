import { defineCommand, showUsage } from "citty";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import type { VerifiedArtifact } from "./verify-artifact";

import { takeOptions } from "./options";

// Use a fresh Bun resolver rooted at the deployment. This avoids cached source
// resolutions from the build and lets us reuse the exact startup manifest checks.
// Never load application preloads, dotenv files, scripts or missing packages.
async function inspect(root: string) {
  if (!existsSync(root))
    throw new Error("Missing standalone artifact. Run stack build --standalone.");
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      "--config=/dev/null",
      "--no-env-file",
      "--no-install",
      join(import.meta.dir, "verify-artifact.ts"),
    ],
    { cwd: root, env: { NODE_ENV: "production" } },
  ).catch((error: Error & { stderr?: string }) => {
    throw new Error(error.stderr?.trim() || error.message, { cause: error });
  });
  return JSON.parse(stdout) as VerifiedArtifact;
}

/** Only the build may extend the inventory. The verify command stays read-only. */
export async function verifyBuild(root: string) {
  const { runtimePackages, computed } = await inspect(root);
  if (Object.keys(computed).length) {
    const path = join(root, ".stack-inventory.json");
    const inventory = JSON.parse(await readFile(path, "utf8"));
    await writeFile(path, JSON.stringify({ ...inventory, computed }) + "\n");
  }
  return runtimePackages;
}

const verify = defineCommand({
  meta: { name: "verify", description: "Verify a standalone deployment offline" },
  args: {
    standalone: { type: "boolean", description: "Check dist/standalone or the current deployment" },
    json: { type: "boolean", description: "Output JSON" },
    smoke: { type: "boolean", description: "Run the relocated app against disposable services" },
    "smoke-env": { type: "string", description: "JSON file with disposable service settings" },
    "allow-migrations": {
      type: "boolean",
      description: "Allow smoke startup to migrate a disposable database",
    },
    path: { type: "string", description: "HTTP smoke path (default /)" },
    asset: { type: "string", description: "Public asset path to compare with the packaged bytes" },
    command: { type: "string", description: "Run a declared entry during smoke testing" },
  },
  async run({ rawArgs }) {
    const boundary = rawArgs.indexOf("--");
    const options = boundary === -1 ? rawArgs : rawArgs.slice(0, boundary);
    if (options.includes("--help") || options.includes("-h")) {
      await showUsage(verify, { meta: { name: "stack" } });
      return;
    }
    const json = options.includes("--json");
    try {
      const { values, rest } = takeOptions(
        rawArgs,
        ["smoke-env", "path", "asset", "command"],
        ["standalone", "json", "smoke", "allow-migrations"],
      );
      if (!values.standalone) throw new Error("Specify --standalone to verify a deployment.");
      if (rest.length && (!values.command || rest[0] !== "--"))
        throw new Error("Unexpected verify arguments.");
      if (
        !values.smoke &&
        Object.keys(values).some((key) => key !== "standalone" && key !== "json")
      )
        throw new Error("Active checks require --smoke.");
      const root = resolve(existsSync(".stack-inventory.json") ? "." : "dist/standalone");
      const artifact = await inspect(root);
      const checks = ["offline"];
      if (values.smoke) {
        const { smokeStandalone } = await import("./verify-smoke");
        checks.push(...(await smokeStandalone(root, artifact, values, rest.slice(1))));
      }
      console.log(
        json ? JSON.stringify({ ok: true, checks }) : `Standalone verified (${checks.join(", ")}).`,
      );
    } catch (error) {
      if (!json) throw error;
      console.log(
        JSON.stringify({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      process.exitCode = 1;
    }
  },
});

export default verify;
