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
  loadApplication: () => Promise<{ app: App }>,
  { env, onStop, shutdownTimeoutMs = 30_000, ...options }: StartServerOptions<App> = {},
): Promise<App> {
  assertStartupAllowed();
  duration(shutdownTimeoutMs, "shutdownTimeoutMs", true);
  const selected = process.env._SERVE_CLIENT === "0" ? { ...env, client: false as const } : env;
  const acquired = Promise.withResolvers<App | undefined>();
  let application: App | undefined;
  const stopping = new AbortController();
  const shutdown = async (status: number) => {
    if (stopping.signal.aborted) return;
    stopping.abort(status);
    // A short HTTP budget must never preempt Kit's process-group escalation.
    // Once the loader returns, the acquired app determines its own budget.
    const progress = { status, phase: "waiting for application startup" };
    let deadline = application
      ? undefined
      : shutdownDeadline("HTTP", 30_000 + jobsCleanupTimeoutMs, progress);
    console.error(chalkStderr.red("Stopping..."));
    try {
      const app = await acquired.promise;
      if (!app) return;
      clearTimeout(deadline);
      const grace = applicationJobsShutdownTimeout(app);
      const budget = grace === undefined ? shutdownTimeoutMs : grace + jobsCleanupTimeoutMs;
      deadline = shutdownDeadline("HTTP", budget, progress);
      const attempt = async (phase: string, action: () => unknown) => {
        progress.phase = phase;
        try {
          await action();
        } catch (error) {
          // A later cleanup step may hang, so record each failure immediately.
          progress.status = 1;
          process.exitCode = 1;
          console.error(error);
        }
      };
      await attempt("draining requests", () => app.server?.stop(false));
      await attempt("closing Jobs producer", () => closeApplicationJobs(app));
      await attempt("application cleanup", async () => {
        if (onStop) await onStop(status, app);
        else if (app.server) await app.stop();
      });
      // A failed shutdown step must not leave the HTTP listener running.
      if (progress.status === 1 && app.server)
        await attempt("stopping HTTP listener", () => app.stop());
    } finally {
      if (progress.status === 1) process.exitCode = 1;
      progress.phase = "waiting for process exit";
      deadline?.unref();
      removeSignals();
      // Release the managed process group as soon as application cleanup completes.
      if (process.env._STACK_LOCAL_SESSION === "1" && process.connected)
        process.send?.({ type: "stack:shutdown-complete" }, () => {});
    }
  };
  const interrupt = () => {
    void shutdown(130);
  };
  const terminate = () => {
    void shutdown(143);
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
    const { app } = await loadApplication();
    application = app;
    acquired.resolve(app);
    if (stopping.signal.aborted) return app;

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
      if (!stopping.signal.aborted) removeSignals();
    });
    await app.modules;
    await validateApplicationAuth(app);
    if (stopping.signal.aborted) return app;
    await startApplicationJobs(app);
    if (stopping.signal.aborted) return app;
    app.listen({ hostname: config.host, port: config.port, reusePort: false });
    console.log(`API listening at ${app.server?.url}`);
    return app;
  } catch (error) {
    acquired.resolve(undefined);
    if (stopping.signal.aborted) {
      if (application) return application;
      // Kit has finished stopping its process group. A top-level rejection
      // would replace the original signal status with Bun's generic failure.
      process.exit(stopping.signal.reason);
    }
    removeSignals();
    if (application) {
      try {
        await closeApplicationJobs(application);
      } finally {
        await onStop?.(1, application);
      }
    }
    throw error;
  }
}
