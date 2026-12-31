import type { JobsOptions, RedisOptions } from "bullmq";

import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import type { CreateJobsOptions, QueueDefinitions } from "../../jobs/types";

import { loadServerEnv } from "../../env/server";
import { environment } from "../options";

export async function loadRegistry(path: string, profile: string, remote: boolean) {
  const file = resolve(path);
  if (!existsSync(file))
    throw new Error(
      "Missing jobs registry. Export jobs from src/server/jobs/index.ts or pass --registry <file>.",
    );
  if (
    ["src/server/worker.ts", "src/server/index.ts"].some(
      (entry) => existsSync(entry) && realpathSync(entry) === realpathSync(file),
    )
  )
    throw new Error("Pass the jobs registry, never a worker or server entry.");
  const env: NodeJS.ProcessEnv = environment(profile, remote ? "production" : "development");
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
  Object.assign(process.env, env);
  process.env._STACK_JOBS_DASHBOARD = "1";
  try {
    await loadServerEnv({ client: false });
  } catch {
    throw new Error(
      "Cannot load server settings. Check the selected --env profile with stack env.",
    );
  }
  let jobs: CreateJobsOptions<QueueDefinitions>;
  try {
    jobs = (await import(pathToFileURL(file).href)).jobs;
  } catch {
    throw new Error(
      "Cannot import the registry. Check its imports and server settings. Pass only definitions, never a server or worker entry.",
    );
  }
  if (!jobs?.queues || !Object.keys(jobs.queues).length)
    throw new Error(
      "Export a named jobs object with queues and connection, as for startJobsWorker.",
    );
  return jobs;
}

// Registry metadata is always visible. Never serialize the schema, connection,
// handler, arbitrary native options or the application module namespace.
function policy(options: JobsOptions) {
  const { attempts, delay, priority, removeOnComplete, removeOnFail, backoff } = options;
  function retention(value: JobsOptions["removeOnComplete"]) {
    if (!value || typeof value !== "object") return value;
    return "age" in value
      ? { age: value.age, count: value.count, limit: value.limit }
      : { count: value.count };
  }
  return {
    attempts,
    delay,
    priority,
    removeOnComplete: retention(removeOnComplete),
    removeOnFail: retention(removeOnFail),
    backoff:
      backoff && typeof backoff === "object"
        ? { type: backoff.type, delay: backoff.delay, jitter: backoff.jitter }
        : backoff,
  };
}

export function describeQueues(queues: QueueDefinitions) {
  const entries = Object.entries(queues);
  if (entries.length > 100) throw new Error("Use a smaller --registry (up to 100 queues).");
  return entries.map(([alias, queue]) => {
    if (!queue?.name || queue.name.includes(":") || !queue.jobs)
      throw new Error("Invalid queue registry. Use defineQueue for each queue.");
    return {
      alias,
      name: queue.name,
      concurrency: queue.worker?.concurrency ?? 1,
      execution: queue.worker?.sandbox ?? "inline",
      definitions: Object.entries(queue.jobs).map(([name, job]) => ({
        name,
        vendor: job.input["~standard"].vendor,
        phases: job.phases ?? ["processing"],
        defaults: policy({ ...queue.options?.defaultJobOptions, ...job.defaults }),
      })),
    };
  });
}

export type Registry = ReturnType<typeof describeQueues>;

export function redisTarget(connection: RedisOptions, remote: boolean, override?: string) {
  if (override === "") throw new Error("STACK_JOBS_DASHBOARD_REDIS_URL must not be empty.");
  if (override && !remote) throw new Error("STACK_JOBS_DASHBOARD_REDIS_URL requires --remote.");
  const options = override ? { url: override } : connection;
  if (!options || options.connect || options.redisOptions || options.nodes || options.keyPrefix)
    throw new Error(
      "Use plain Redis URL or host/port options, or set STACK_JOBS_DASHBOARD_REDIS_URL with --remote.",
    );
  let url: URL;
  try {
    const host = options.host ?? "127.0.0.1";
    const hostname = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
    url = new URL(options.url ?? `redis://${hostname}:${options.port ?? 6379}`);
    if (options.username !== undefined) url.username = options.username;
    if (options.password !== undefined) url.password = options.password;
    if (options.db !== undefined) url.pathname = String(options.db);
    if (options.tls) url.protocol = "rediss:";
    if (!["redis:", "rediss:", "redis+unix:"].includes(url.protocol) || url.search || url.hash)
      throw new Error();
    if (url.protocol === "redis+unix:" && (url.host || !url.pathname.startsWith("/")))
      throw new Error();
    if (url.protocol !== "redis+unix:" && (!url.hostname || !/^\/?\d*$/.test(url.pathname)))
      throw new Error();
  } catch {
    throw new Error("Invalid dashboard Redis connection. Check the URL, port and database number.");
  }
  const socket = url.protocol === "redis+unix:";
  const local = socket || ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!local && !remote)
    throw new Error("Non-local Redis requires --remote and TLS or a loopback tunnel.");
  if (!local && (url.protocol !== "rediss:" || options.tls?.rejectUnauthorized === false))
    throw new Error("Use rediss:// with certificate verification or a secure loopback tunnel.");
  const database = socket ? 0 : Number(url.pathname.slice(1));
  const mask = url.username || url.password ? "••••:••••@" : "";
  return {
    redisUri: socket ? "redis+unix:///••••" : `${url.protocol}//${mask}${url.host}/${database}`,
    url: url.href,
    tls: options.tls,
    database,
    transport: socket ? "Unix socket" : url.protocol === "rediss:" ? "TLS" : "Loopback",
  };
}
