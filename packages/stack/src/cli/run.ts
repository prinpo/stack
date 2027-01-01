import { defineCommand, showUsage } from "citty";
import { existsSync } from "node:fs";

import { buildManifestPath, readBuildManifest } from "../build-manifest";
import { readStackConfig } from "../config/load";
import { runtimeFile } from "../runtime-files";
import { environment, profileArgs, takeOptions } from "./options";
import { declaredEntry } from "./scripts";

const run = defineCommand({
  meta: { name: "run", description: "Run a declared standalone entry with Bun" },
  args: {
    name: {
      type: "positional",
      required: false,
      description: "Entry name followed by -- and its arguments",
    },
    ...profileArgs,
    source: { type: "boolean", description: "Use stack.config.ts even when a build exists" },
    built: { type: "boolean", description: "Require a successful build" },
  },
  async run({ rawArgs }) {
    const boundary = rawArgs.indexOf("--");
    const options = boundary < 0 ? rawArgs : rawArgs.slice(0, boundary);
    if (options.includes("--help") || options.includes("-h")) {
      await showUsage(run, { meta: { name: "stack" } });
      return;
    }
    const { values, rest } = takeOptions(options, ["env"], ["source", "built"]);
    if (rest.length !== 1 || rest[0].startsWith("-") || (values.source && values.built))
      throw new Error("Usage: stack run NAME [--env PROFILE] [--source | --built] [-- ARGS...]");
    const built = !values.source && (values.built || existsSync(buildManifestPath));
    const { config } = built ? readBuildManifest() : await readStackConfig();
    const entry = declaredEntry(config.standalone, rest[0]);
    if (!entry)
      throw new Error(
        `Unknown standalone entry ${JSON.stringify(rest[0])}. Declare it in standalone.entries.`,
      );
    const path = runtimeFile(entry, built ? "dist/server" : "");
    const env: NodeJS.ProcessEnv = environment(
      typeof values.env === "string" ? values.env : undefined,
      built ? "production" : "development",
    );
    if (built) env._STACK_DATABASE_BUILT = "1";
    else delete env._STACK_DATABASE_BUILT;
    const inherited = Object.fromEntries(
      Object.entries(env).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
    const args = boundary < 0 ? [] : rawArgs.slice(boundary + 1);
    process.execve!(
      process.execPath,
      [process.execPath, "--no-env-file", path, ...args],
      inherited,
    );
  },
});
export default run;
