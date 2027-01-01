import type { Queue } from "bullmq";

import type { ServerEnvOptions } from "../env/server";
import type { CreateJobsOptions, JobsRuntime, QueueDefinitions } from "./types";

import { loadServerEnv } from "../env/server";
import { assertStartupAllowed } from "../startup-guard";
import { duration, exitOnShutdownTimeout } from "../timeouts";
import { beforeDeadline, withCleanupDeadline } from "./deadline";
import { WorkerResources } from "./resources";
import { createWorkerRuntime } from "./runtime";

export interface WorkerStartupContext {
  readonly check: boolean;
  readonly signal: AbortSignal;
  readonly resources: AsyncDisposableStack;
}

export interface StartJobsWorkerOptions<Q extends QueueDefinitions> {
  env?: Omit<ServerEnvOptions, "client">;
  /** Bounds environment and application loading before the registry is available. */
  loadTimeoutMs?: number;
  /** Read-only checks on both real starts and --check. */
  preflight?(this: void, context: WorkerStartupContext): void | Promise<void>;
  /** Real workers only, after preflight and before schedule registration and consumption. */
  setup?(
    this: void,
    context: WorkerStartupContext & {
      queue(alias: keyof Q & string): Queue<unknown, unknown>;
    },
  ): void | Promise<void>;
}

/** Own the host from environment loading through the last application cleanup. */
export async function startJobsWorker<const Q extends QueueDefinitions>(
  load: (context: WorkerStartupContext) => Promise<{ jobs: CreateJobsOptions<Q> }>,
  options: StartJobsWorkerOptions<Q> = {},
): Promise<JobsRuntime<Q>> {
  assertStartupAllowed();
  const loadTimeout = duration(options.loadTimeoutMs ?? 10_000, "loadTimeoutMs");
  const check = process.env._STACK_JOBS_CHECK === "1";
  const controller = new AbortController();
  const resources = new WorkerResources();
  const context = { check, signal: controller.signal, resources };
  let closeRuntime: (() => Promise<void>) | undefined;
  let closing: Promise<void> | undefined;
  let stopping: Promise<never> | undefined;
  let exitStatus: number | undefined;
  let startupFailure: { error: unknown } | undefined;

  // A signal can join an existing close. Only its original timer can force exit.
  const onCleanupTimeout = (budget: number, failures: readonly unknown[] = []) => {
    if (exitStatus === undefined) return;
    const errors = [...resources.pendingFailures, ...failures];
    for (const error of errors) console.error(error);
    exitOnShutdownTimeout(
      "Jobs worker",
      budget,
      "worker drain and cleanup",
      errors.length ? 1 : exitStatus,
    );
  };

  const close = () => {
    if (closing) return closing;
    const done = Promise.withResolvers<void>();
    closing = done.promise.finally(() => {
      process.off("SIGTERM", terminate);
      process.off("SIGINT", interrupt);
    });
    const cleanup = closeRuntime
      ? closeRuntime()
      : withCleanupDeadline(
          0,
          "loader cleanup",
          () => {
            controller.abort(new Error("Jobs loading was interrupted"));
            return resources.disposeAsync();
          },
          onCleanupTimeout,
        );
    void cleanup.then(done.resolve, done.reject);
    return closing;
  };

  const stop = (status: number) => {
    if (exitStatus !== undefined) return;
    if (startupFailure) {
      console.error(startupFailure.error);
      status = 1;
    }
    exitStatus = status;
    process.exitCode = status;
    // Never resume the application entry after an interrupted start. The
    // loader or a hook may still have outstanding handles and ignore abort.
    stopping = close().then(
      () => process.exit(status),
      (error) => {
        console.error(error);
        process.exit(1);
      },
    );
  };
  const interrupt = () => stop(130);
  const terminate = () => stop(143);
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  try {
    const { jobs } = await beforeDeadline(
      loadServerEnv({ ...options.env, client: false }).then(() => {
        controller.signal.throwIfAborted();
        return load(context);
      }),
      Date.now() + loadTimeout,
      "worker loading",
      controller.signal,
    );
    controller.signal.throwIfAborted();
    const host = createWorkerRuntime(
      jobs,
      check ? "check" : "worker",
      (error) => {
        if (closing) return;
        console.error(error);
        stop(1);
        return jobs.onError?.(error);
      },
      {
        controller,
        resources,
        preflight: options.preflight,
        setup: options.setup,
        host: { onCleanupTimeout },
      },
    );
    closeRuntime = host.close.bind(host);
    host.close = close;
    await host.start();
    if (stopping) return stopping;
    if (check) {
      await close();
      if (stopping) return stopping;
      process.exit(process.exitCode ?? 0);
    }
    controller.signal.throwIfAborted();
    return host;
  } catch (error) {
    if (stopping) return stopping;
    if (closing) throw error;
    // A signal during disposal takes over process exit but must keep the failure.
    startupFailure = { error };
    try {
      await close();
    } catch (cleanupError) {
      if (stopping) return stopping;
      throw new AggregateError([error, cleanupError], "Jobs startup and cleanup failed");
    }
    if (stopping) return stopping;
    throw error;
  }
}
