import type { CreateJobsOptions, QueueDefinitions, RedisOptions } from "@prinpo/stack/jobs";

import { RedisClient } from "bun";

import { beforeDeadline } from "../../../jobs/deadline";
import { redisUrl } from "../../../jobs/redis-url";
import { describeQueues } from "./registry";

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
    url = redisUrl(options);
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

export function dashboardStore(jobs: CreateJobsOptions<QueueDefinitions>, remote: boolean) {
  return {
    registry: describeQueues(jobs.queues),
    queues: jobs.queues,
    prefix: jobs.prefix ?? "bull",
    target: redisTarget(jobs.connection, remote, process.env.STACK_JOBS_DASHBOARD_REDIS_URL),
  };
}
export type DashboardStore = ReturnType<typeof dashboardStore>;

// Inspection must never create a producer or reconnect after the request ends.
export function connect(target: DashboardStore["target"]) {
  return new RedisClient(target.url, {
    tls: target.tls,
    autoReconnect: false,
    maxRetries: 0,
    connectionTimeout: 2500,
  });
}

export async function readRedis<T>(
  store: DashboardStore,
  read: (client: RedisClient) => Promise<T>,
) {
  const client = connect(store.target);
  try {
    return await beforeDeadline(
      client.connect().then(() => read(client)),
      Date.now() + 5000,
      "dashboard read",
    );
  } finally {
    client.close();
  }
}
