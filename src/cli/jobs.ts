import { defineCommand, showUsage } from "citty";
import { existsSync } from "node:fs";

import { profileArgs, takeOptions } from "./options";
import { intro } from "./output";

export const defaultDashboardPort = 7085;

export function dashboardRegistry() {
  return existsSync("src/server/jobs.ts") ? "src/server/jobs.ts" : "src/server/jobs/index.ts";
}

const dashboard = defineCommand({
  meta: {
    name: "dashboard",
    description: "Inspect registered queues and workers on a private loopback dashboard",
  },
  args: {
    ...profileArgs,
    registry: {
      type: "string",
      description:
        "Module exporting jobs (defaults to src/server/jobs.ts or src/server/jobs/index.ts)",
    },
    port: {
      type: "string",
      description: `Starting port (default ${defaultDashboardPort}). Skips busy ports. Use 0 for OS assignment.`,
    },
    remote: {
      type: "boolean",
      description:
        "Allow remote Redis, a non-development profile or STACK_JOBS_DASHBOARD_REDIS_URL",
    },
    actions: {
      type: "boolean",
      description: "Allow job changes in this private dashboard session",
    },
    payloads: {
      type: "boolean",
      description: "Expose sensitive job inputs, outputs, options, errors and logs to this session",
    },
  },
  async run({ rawArgs }) {
    if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
      await showUsage(dashboard, { meta: { name: "stack jobs" } });
      return;
    }
    const { values, rest } = takeOptions(
      rawArgs,
      ["registry", "port", "env"],
      ["remote", "payloads", "actions"],
    );
    if (rest.length)
      throw new Error(
        "Unexpected dashboard arguments. See stack jobs dashboard --help. Never pass credentials on the command line.",
      );
    const port = String(values.port ?? defaultDashboardPort);
    if (!/^\d+$/.test(port) || Number(port) > 65535)
      throw new Error("--port must be an integer from 0 to 65535.");
    const profile = String(values.env ?? process.env.APP_ENV ?? "development");
    if (!/^[\w.-]+$/.test(profile)) throw new Error("Invalid --env profile name.");
    if (!values.remote && profile !== "development")
      throw new Error("Use --remote to inspect a non-development profile.");
    if (!existsSync(new URL("./jobs-dashboard/server/index.ts", import.meta.url)))
      throw new Error("Run the dashboard from the source app with the installed Stack package.");
    intro("Jobs dashboard", profile);
    const { startDashboard } = await import("./jobs-dashboard/server");
    await startDashboard({
      profile,
      port: Number(port),
      path: String(values.registry ?? dashboardRegistry()),
      mode: values.remote ? "production" : "development",
      remote: !!values.remote,
      payloads: !!values.payloads,
      actions: !!values.actions,
    });
  },
});

const jobs = defineCommand({
  meta: { name: "jobs", description: "Observe background jobs and workers" },
  subCommands: { dashboard },
  async run({ rawArgs }) {
    if (!rawArgs.length || rawArgs[0] === "--help" || rawArgs[0] === "-h")
      await showUsage(jobs, { meta: { name: "stack" } });
  },
});
export default jobs;
