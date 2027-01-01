#!/usr/bin/env -S bun --no-env-file
import { defineCommand, renderUsage, runCommand } from "citty";
import { existsSync } from "node:fs";

import { version } from "../../package.json";
import { intro } from "./output";

const subCommands = {
  init: () => import("./init").then((module) => module.default),
  dev: () => import("./lifecycle").then((module) => module.dev),
  build: () => import("./build").then((module) => module.default),
  run: () => import("./run").then((module) => module.default),
  verify: () => import("./verify").then((module) => module.default),
  preflight: () => import("./preflight").then((module) => module.default),
  upgrade: () => import("./upgrade").then((module) => module.default),
  preview: () => import("./lifecycle").then((module) => module.preview),
  start: () => import("./lifecycle").then((module) => module.start),
  worker: () => import("./worker").then((module) => module.default),
  jobs: () => import("./jobs").then((module) => module.default),
  docker: () => import("./docker").then((module) => module.default),
  logs: () => import("./logs").then((module) => module.default),
  env: () => import("./env").then((module) => module.default),
  doctor: () => import("./doctor").then((module) => module.default),
  auth: () => import("./auth").then((module) => module.default),
  i18n: () => import("./i18n").then((module) => module.default),
  db: () => import("./database").then((module) => module.default),
};

const main = defineCommand({
  meta: { name: "stack", version, description: "Application workflows for Stack" },
  args: {
    help: { type: "boolean", alias: "h", description: "Show help" },
    version: { type: "boolean", alias: "v", description: "Show version" },
  },
  subCommands,
});

try {
  const args = process.argv.slice(2);
  if (!args.length || args[0] === "--help" || args[0] === "-h") {
    intro();
    // citty loads each command module to render its description. A deployed
    // app omits the dependencies of source-only commands such as init.
    const deployed = existsSync(".stack-inventory.json");
    const { start, worker, run, preflight, verify, jobs } = subCommands;
    const usage = await renderUsage(
      deployed ? { ...main, subCommands: { start, worker, run, preflight, verify, jobs } } : main,
    );
    // Replace citty's first paragraph with the shared Stack branding.
    console.log(usage.slice(usage.indexOf("\n\n") + 2));
  } else if (args.length === 1 && ["--version", "-v"].includes(args[0])) console.log(version);
  else if (args[0].startsWith("-")) throw new Error(`Unknown option ${args[0]}. Use stack --help.`);
  else await runCommand(main, { rawArgs: args });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode ||= 1;
}
