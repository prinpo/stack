import type { CreateJobsOptions, QueueDefinitions } from "@prinpo/stack/jobs";

import { loadServerEnv } from "@prinpo/stack/env/server";
import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { environment } from "./options";

export async function loadRegistry(path: string, profile: string, mode: string) {
  const file = resolve(path);
  if (!existsSync(file))
    throw new Error(
      "Missing jobs registry. Export jobs from src/server/jobs/index.ts or pass --registry <file>.",
    );
  if (
    [
      "src/server/worker.ts",
      "src/server/index.ts",
      "dist/server/src/server/worker.ts",
      "dist/server/src/server/index.ts",
      "dist/server/index.js",
    ].some((entry) => existsSync(entry) && realpathSync(entry) === realpathSync(file))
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
