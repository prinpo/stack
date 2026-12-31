import type { ServerEnvOptions } from "../env/server";
import type { CreateJobsOptions, QueueDefinitions } from "./types";

import { loadServerEnv } from "../env/server";
import { shutdownDeadline } from "../timeouts";
import { jobsCleanupTimeoutMs } from "./lifecycle";
import { createWorkerRuntime } from "./runtime";

/** Own the host from environment loading through the last application cleanup. */
export async function startJobsWorker<const Q extends QueueDefinitions>(
  load: () => Promise<{ jobs: CreateJobsOptions<Q> }>,
  { env }: { env?: Omit<ServerEnvOptions, "client"> } = {},
) {
  if (process.env._STACK_JOBS_DASHBOARD === "1")
    throw new Error("Cannot start jobs from a dashboard registry. Import only definitions.");
  const check = process.env._STACK_JOBS_CHECK === "1";
  const loading = loadServerEnv({ ...env, client: false })
    .then(load)
    .then(({ jobs }) =>
      createWorkerRuntime(jobs, check ? "check" : "worker", (error) => {
        if (closing) return;
        console.error(error);
        stop(1);
        return jobs.onError?.(error);
      }),
    );
  let host: Awaited<typeof loading> | undefined;
  let closing: Promise<void> | undefined;
  let stopping: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      try {
        await (await loading).close();
      } finally {
        process.off("SIGTERM", terminate);
        process.off("SIGINT", interrupt);
      }
    })());
  const stop = (status: number) => {
    if (closing) return;
    const budget = (host?.shutdownTimeoutMs ?? 30_000) + jobsCleanupTimeoutMs;
    const progress = { status, phase: "worker drain and cleanup" };
    const deadline = shutdownDeadline("Jobs worker", budget, progress);
    stopping = close()
      .catch((error) => {
        progress.status = 1;
        process.exitCode = 1;
        console.error(error);
      })
      .finally(() => {
        progress.phase = "waiting for process exit";
        deadline.unref();
        // A dead consumer must release its supervisor even with other live handles.
        if (status === 1) process.exit(1);
      });
  };
  const interrupt = () => stop(130);
  const terminate = () => stop(143);
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  try {
    host = await loading;
    if (!closing) await host.start();
    if (closing || check) await close();
    return Object.assign({}, host, { close });
  } catch (error) {
    if (stopping && host) {
      // The signal handler owns cleanup errors during interrupted setup.
      await stopping;
      return Object.assign({}, host, { close });
    }
    await close();
    throw error;
  }
}
