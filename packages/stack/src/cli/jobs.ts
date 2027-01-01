import type { RedisOptions } from "bullmq";

import { readWorkerLeases } from "@prinpo/stack/jobs/observer";
import { RedisClient } from "bun";
import { defineCommand, showUsage } from "citty";
import { existsSync } from "node:fs";

import { queueMetrics } from "../jobs/health";
import { redisUrl } from "../jobs/redis-url";
import { loadRegistry } from "./jobs-registry";
import { profileArgs, takeOptions } from "./options";
import { intro } from "./output";
import { probeArgs, probeFile, runProbe, sendProbe } from "./probe";

export const defaultDashboardPort = 7085;

export function dashboardRegistry() {
  return existsSync("src/server/jobs.ts") ? "src/server/jobs.ts" : "src/server/jobs/index.ts";
}

async function jobsStatus(file: string) {
  const jobs = await loadRegistry(file, process.env.APP_ENV!, "production");
  const registry = Object.entries(jobs.queues).map(([alias, { name }]) => ({ alias, name }));
  if (
    registry.length > 100 ||
    registry.some(({ name }) => typeof name !== "string" || !name || name.includes(":"))
  )
    throw new Error("Invalid queue registry.");
  const connection: RedisOptions = jobs.connection;
  if (
    !connection ||
    connection.connect ||
    connection.nodes ||
    connection.redisOptions ||
    connection.keyPrefix
  )
    throw new Error("Use plain Redis URL or host/port options.");
  const url = redisUrl(connection);
  const prefix = jobs.prefix ?? "bull";
  const client = new RedisClient(url.href, {
    tls: connection.tls,
    autoReconnect: false,
    maxRetries: 0,
    connectionTimeout: 2500,
  });
  try {
    await client.connect();
    const [workers, metrics] = await Promise.all([
      Promise.all(registry.map(({ name }) => readWorkerLeases(client, `${prefix}:${name}:`))),
      Promise.all(registry.map(({ name }) => queueMetrics(client, `${prefix}:${name}:`))),
    ]);
    return {
      ok: true,
      queues: registry.map((queue, i) => ({
        ...queue,
        ...metrics[i],
        workers: workers[i]?.count ?? null,
      })),
    };
  } finally {
    client.close();
  }
}

if (import.meta.main && process.send) await sendProbe(jobsStatus);

const status = defineCommand({
  meta: { name: "status", description: "Read queue and worker metrics without starting consumers" },
  args: {
    ...probeArgs,
    registry: { type: "string", description: "Path to the jobs registry module" },
  },
  async run({ rawArgs }) {
    if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
      await showUsage(status, { meta: { name: "stack jobs" } });
      return;
    }
    const { values, rest } = takeOptions(
      rawArgs,
      ["registry", "entry", "env", "timeout-ms"],
      ["json"],
    );
    if (rest.length) throw new Error("Unexpected status arguments. See stack jobs status --help.");
    let report;
    try {
      const file = probeFile(
        values.registry ?? (values.entry ? undefined : dashboardRegistry()),
        values.entry,
      );
      report = await runProbe<Awaited<ReturnType<typeof jobsStatus>>>(
        import.meta.path,
        file,
        values,
      );
    } catch {
      report = { ok: false, error: "configuration" };
    }
    if (values.json) console.log(JSON.stringify(report));
    else if ("error" in report)
      console.error(
        `Jobs status ${report.error}. Check the registry, server environment and Redis access.`,
      );
    else
      for (const queue of report.queues)
        console.log(
          `${JSON.stringify(queue.alias)} · workers ${queue.workers ?? "unknown"} · backlog ${queue.backlog} · active ${queue.counts.active} · completed ${queue.counts.completed} · failed ${queue.counts.failed} · ${queue.latencyMs} ms`,
        );
    if (!report.ok) process.exitCode = 1;
  },
});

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
  subCommands: { status, dashboard },
  async run({ rawArgs }) {
    if (!rawArgs.length || rawArgs[0] === "--help" || rawArgs[0] === "-h")
      await showUsage(jobs, { meta: { name: "stack" } });
  },
});
export default jobs;
