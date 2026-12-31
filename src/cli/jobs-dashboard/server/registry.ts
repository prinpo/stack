import type { CreateJobsOptions, JobsOptions, QueueDefinitions } from "@prinpo/stack/jobs";

import { loadServerEnv } from "@prinpo/stack/env/server";
import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { submissionOptions } from "../../../jobs/definitions";
import { environment } from "../../options";

export async function loadRegistry(path: string, profile: string, mode: string) {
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
  const env: NodeJS.ProcessEnv = environment(profile, mode);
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
        defaults: policy(submissionOptions(queue, job)),
      })),
    };
  });
}

export type Registry = ReturnType<typeof describeQueues>;
