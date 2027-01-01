import type { AnyElysia } from "elysia";

import { chalkStderr } from "chalk";

import { validateApplicationAuth } from "./auth/startup";
import { migrateProductionDatabase } from "./database/startup";
import { injectClientEnv } from "./env/html";
import { type ServerEnvOptions, loadServerEnv } from "./env/server";
import {
  applicationJobsShutdownTimeout,
  closeApplicationJobs,
  jobsCleanupTimeoutMs,
  startApplicationJobs,
} from "./jobs/lifecycle";
import { prepareServerPort } from "./ports";
import { type ServeAppPluginsOptions, serveAppPlugin } from "./serve-app";
import { assertStartupAllowed } from "./startup-guard";
import { duration, shutdownDeadline } from "./timeouts";

export type StartServerOptions<App extends AnyElysia = AnyElysia> = ServeAppPluginsOptions & {
  env?: ServerEnvOptions;
  /** Total signal shutdown budget in milliseconds without a Jobs runtime. Defaults to 30,000. */
  shutdownTimeoutMs?: number;
  /** Replace the default app.stop() action on SIGINT/SIGTERM. Stack owns logging and exit status. */
  onStop?: (status: number, app: App) => void | Promise<void>;
};

/** Validate configuration before importing application modules or opening a listener. */
export async function startServer<App extends AnyElysia>(
  loadApplication: (resources: AsyncDisposableStack) => Promise<{ app: App }>,
  { env, onStop, shutdownTimeoutMs = 30_000, ...options }: StartServerOptions<App> = {},
): Promise<App> {
  assertStartupAllowed();
  duration(shutdownTimeoutMs, "shutdownTimeoutMs", true);
  const selected = process.env._SERVE_CLIENT === "0" ? { ...env, client: false as const } : env;
  const acquired = Promise.withResolvers<App | undefined>();
  const initialized = Promise.withResolvers<void>();
  let application: App | undefined;
  let startingJobs = false;
  const resources = new AsyncDisposableStack();
  const stopping = new AbortController();
  const budget = (app?: App) => {
    const grace = app && applicationJobsShutdownTimeout(app);
    return grace === undefined
      ? shutdownTimeoutMs
      : Math.min(grace + jobsCleanupTimeoutMs, 2_147_483_647);
  };
  const cleanup = async (app: App | undefined, progress: { status: number; phase: string }) => {
    const status = progress.status;
    const attempt = async (phase: string, action: () => unknown) => {
      progress.phase = phase;
      try {
        await action();
      } catch (error) {
        // A later step may hang, so record each failure immediately.
        progress.status = 1;
        if (status !== 1) process.exitCode = 1;
        console.error(error);
      }
    };
    // Jobs can cancel a pending readiness wait. Other startup hooks may still
    // use loader resources, so let them settle before unwinding ownership.
    const cancelJobs = startingJobs;
    if (app && cancelJobs)
      await attempt("cancelling Jobs startup", () => closeApplicationJobs(app));
    progress.phase = "waiting for application startup";
    await initialized.promise;
    if (app) {
      await attempt("draining requests", () => app.server?.stop(false));
      if (!cancelJobs) await attempt("closing Jobs producer", () => closeApplicationJobs(app));
      await attempt("application cleanup", async () => {
        if (onStop) await onStop(status, app);
        else if (app.server) await app.stop();
      });
      if (progress.status === 1 && app.server)
        await attempt("stopping HTTP listener", () => app.stop());
    }
    await attempt("disposing application resources", () => resources.disposeAsync());
  };
  const shutdown = async (status: number) => {
    if (stopping.signal.aborted) return;
    stopping.abort(status);
    // A short HTTP budget must never preempt Kit's process-group escalation.
    // Once the loader returns, the acquired app determines its own budget.
    const progress = { status, phase: "waiting for application startup" };
    let deadline = application
      ? undefined
      : shutdownDeadline("HTTP", 30_000 + jobsCleanupTimeoutMs, progress).timer;
    console.error(chalkStderr.red("Stopping..."));
    try {
      const app = await acquired.promise;
      clearTimeout(deadline);
      deadline = shutdownDeadline("HTTP", budget(app), progress).timer;
      await cleanup(app, progress);
    } finally {
      process.exitCode = progress.status;
      progress.phase = "waiting for process exit";
      deadline?.unref();
      removeSignals();
      // Release the managed process group as soon as application cleanup completes.
      if (process.env._STACK_LOCAL_SESSION === "1" && process.connected)
        process.send?.({ type: "stack:shutdown-complete" }, () => {});
    }
  };
  let closing: Promise<void> | undefined;
  const interrupt = () => {
    closing ??= shutdown(130);
  };
  const terminate = () => {
    closing ??= shutdown(143);
  };
  const removeSignals = () => {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  try {
    using _port = await prepareServerPort(selected?.server);
    const config = await loadServerEnv(selected);
    if (config.mode === "production") await migrateProductionDatabase(stopping.signal);
    stopping.signal.throwIfAborted();
    const { app } = await loadApplication(resources);
    application = app;
    acquired.resolve(app);
    // Async plugins may already be running even when a signal interrupted the loader.
    await app.modules;
    stopping.signal.throwIfAborted();

    if (config.mode === "production" && selected?.client !== false) {
      const custom = options.transformIndexHtml;
      app.use(
        await serveAppPlugin({
          ...options,
          transformIndexHtml: async (html) =>
            injectClientEnv(
              custom ? await custom(html) : html,
              config.clientValues,
              config.clientKeys,
            ),
        }),
      );
    }

    app.onStop(() => {
      if (stopping.signal.aborted) return;
      // Direct app.stop() invokes native hooks without awaiting their promises.
      removeSignals();
      void resources.disposeAsync().catch(console.error);
    });
    stopping.signal.throwIfAborted();
    await validateApplicationAuth(app);
    stopping.signal.throwIfAborted();
    startingJobs = true;
    await startApplicationJobs(app);
    startingJobs = false;
    stopping.signal.throwIfAborted();
    app.listen({ hostname: config.host, port: config.port, reusePort: false });
    initialized.resolve();
    console.log(`API listening at ${app.server?.url}`);
    return app;
  } catch (error) {
    acquired.resolve(undefined);
    initialized.resolve();
    if (stopping.signal.aborted) {
      // Never resume the application entry with an interrupted or closed app.
      await closing;
      process.exit(process.exitCode ?? stopping.signal.reason);
    }
    stopping.abort(1);
    // Preserve the original startup exception, including when a disposer fails.
    const progress = { status: 1, phase: "startup cleanup" };
    const timeout = budget(application);
    let timer: ReturnType<typeof setTimeout>;
    try {
      await Promise.race([
        cleanup(application, progress),
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            console.error(`HTTP startup cleanup timed out after ${timeout} ms (${progress.phase})`);
            resolve();
          }, timeout);
        }),
      ]);
    } finally {
      clearTimeout(timer!);
      removeSignals();
    }
    throw error;
  }
}
