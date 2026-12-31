import { defineCommand, showUsage } from "citty";
import { fileURLToPath } from "node:url";

import type { DatabaseStatus } from "../database/status";

import { checkMigrations } from "../database/check";
import { databaseConfig, isFile } from "../database/files";
import { runKit } from "../database/kit";
import { serverEnvPaths } from "../env/paths";
import { loadServerEnv, loadStaticEnv } from "../env/server";
import { environment, profileArgs, takeOptions } from "./options";

const operations = [
  "generate",
  "migrate",
  "push",
  "pull",
  "studio",
  "check",
  "up",
  "export",
] as const;
const connected = new Set(["migrate", "push", "pull", "studio"]);

function operation(name: (typeof operations)[number]) {
  return defineCommand({
    meta: { name, description: `Native Drizzle Kit ${name}` },
    args: profileArgs,
    async run({ rawArgs }) {
      const { values, rest } = takeOptions(rawArgs, ["env"]);
      const env: NodeJS.ProcessEnv = environment(
        typeof values.env === "string" ? values.env : undefined,
      );
      const help = rest.includes("--help") || rest.includes("-h");
      if (!help && name === "generate" && rest.includes("--check")) {
        const flags = takeOptions(rest, [], ["check", "json"]);
        if (flags.rest.length)
          throw new Error("Use stack db generate --check [--json] [--env <profile>].");
        const report = await checkMigrations(env);
        console.log(flags.values.json ? JSON.stringify(report) : report.reason);
        if (!report.ready) process.exitCode = 1;
        return;
      }
      if (!help) {
        if (rest.some((arg) => arg === "--out" || arg.startsWith("--out=")))
          throw new Error(
            "Stack owns the migration directory. Remove --out; migrations always use ./migrations.",
          );
        if (!isFile(databaseConfig))
          throw new Error(
            `Missing ${databaseConfig}. Add native Drizzle configuration to enable the Database Block.`,
          );
        if (connected.has(name)) {
          Object.assign(process.env, env);
          await loadServerEnv({ client: false });
          Object.assign(env, process.env);
        } else {
          const graph = await loadStaticEnv(serverEnvPaths(), {
            values: env,
            profile: env.APP_ENV,
          });
          env.__VARLOCK_ENV = JSON.stringify(graph);
        }
      }
      // Native help must not initialize Varlock or require configuration.
      if (help) {
        const { runBun, tool } = await import("./tools");
        await runBun([tool("drizzle-kit", "drizzle-kit"), name, ...rest], env);
        if (name === "generate")
          console.log(
            "  --check [--json]   Check for schema changes offline without writing migrations",
          );
      } else await runKit([name, ...rest], env);
    },
  });
}

const json = { type: "boolean", description: "Output JSON" } as const;

const status = defineCommand({
  meta: { name: "status", description: "Read database migration history without applying changes" },
  args: { ...profileArgs, json },
  async run({ rawArgs }) {
    if (rawArgs.includes("--help") || rawArgs.includes("-h"))
      return showUsage(status, { meta: { name: "stack db" } });
    const { values, rest } = takeOptions(rawArgs, ["env"], ["json"]);
    if (rest.length) throw new Error("Use stack db status [--json] [--env <profile>].");
    let report: DatabaseStatus | undefined;
    try {
      const child = Bun.spawn(
        [
          process.execPath,
          "--no-env-file",
          fileURLToPath(new URL("../database/status.ts", import.meta.url)),
        ],
        {
          env: environment(typeof values.env === "string" ? values.env : undefined),
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          timeout: 30000,
          killSignal: "SIGKILL",
          ipc(message) {
            if (message?.databaseStatus) report = message.databaseStatus;
          },
        },
      );
      if ((await child.exited) !== 0 || !report) throw new Error();
    } catch {
      const error =
        "Cannot read migration history. Check the server profile, drizzle.config.ts, and read access to an existing SQLite file or PostgreSQL URL.";
      console.log(values.json ? JSON.stringify({ error }) : error);
      process.exitCode = 1;
      return;
    }
    if (values.json) console.log(JSON.stringify(report));
    else {
      console.log(`${report.dialect} · ${report.target} · History ${report.history}`);
      for (const key of ["local", "applied", "pending", "missingLocal", "modified"] as const)
        console.log(`${key}: ${report[key]?.join(", ") ?? "unknown"}`);
      console.log(report.guidance);
    }
  },
});

const command = defineCommand({
  meta: { name: "db", description: "Native Drizzle workflows for the application database" },
  subCommands: {
    status,
    ...Object.fromEntries(operations.map((name) => [name, operation(name)])),
  },
  async run({ rawArgs }) {
    if (!rawArgs.length || rawArgs[0] === "--help" || rawArgs[0] === "-h")
      await showUsage(command, { meta: { name: "stack" } });
  },
});
export default command;
