import { spawnSync } from "node:child_process";
import { expect, test } from "vite-plus/test";

import { freePort } from "./test-utils/port";

async function run(source: string) {
  return spawnSync(
    "bun",
    [
      "--no-env-file",
      "--eval",
      `
    import { Elysia, startServer } from "@prinpo/stack/server";
    const options = {env: {client: false}, shutdownTimeoutMs: 500};
    const log = (message) => console.log(message);
    ${source}
  `,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(await freePort()),
        NODE_ENV: "development",
        APP_ENV: "development",
        VARLOCK_TELEMETRY_DISABLED: "1",
      },
      timeout: 4000,
      killSignal: "SIGKILL",
    },
  );
}

test("a partially initialized loader releases every resource and preserves the startup error", async () => {
  const result = await run(`
    try {
      await startServer(async resources => {
        resources.defer(async () => { await Bun.sleep(5); log("first"); });
        resources.defer(() => { throw new Error("disposal failed"); });
        resources.use({[Symbol.dispose]() { log("last"); }});
        throw new Error("loader failed");
      }, {...options,onStop:()=>log("unexpected")});
    } catch (error) { log(error.message); }
  `);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim().split("\n")).toEqual(["last", "first", "loader failed"]);
  expect(result.stderr).toContain("disposal failed");
});

test("a failure after acquisition closes Jobs and invokes onStop before loader cleanup", async () => {
  const result = await run(`
    try {
      await startServer(async resources => {
        resources.defer(() => log("disposed"));
        const app = new Elysia().decorate("__prinpoJobsLifecycle", {
          start() { throw new Error("startup failed"); },
          close() { log("jobs"); throw new Error("jobs failed"); },
          shutdownTimeoutMs: 100,
        });
        return {app};
      }, {...options, onStop(status) { log("stop " + status); throw new Error("stop failed"); }});
    } catch(error) { log(error.message); }
  `);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim().split("\n")).toEqual([
    "jobs",
    "stop 1",
    "disposed",
    "startup failed",
  ]);
  expect(result.stderr).toContain("jobs failed");
  expect(result.stderr).toContain("stop failed");
});

test("a signal during a failing loader waits for disposal before exiting", async () => {
  const result = await run(`
    await startServer(async resources => {
      resources.defer(async () => { await Bun.sleep(25); log("disposed"); });
      process.kill(process.pid, "SIGTERM");
      await Bun.sleep(50);
      throw new Error("interrupted");
    }, options);
  `);
  expect(result.status, result.stderr).toBe(143);
  expect(result.stdout.trim()).toBe("disposed");
  expect(result.stderr).not.toContain("timed out");
});

test("onStop preserves its override and repeated signals share one cleanup despite a failed disposer", async () => {
  const result = await run(`
    await startServer(async resources => {
      resources.defer(() => log("first"));
      resources.defer(async () => {
        process.kill(process.pid, "SIGINT");
        await Bun.sleep(30);
        throw new Error("resource failed");
      });
      return {app: new Elysia().onStop(() => log("native"))};
    }, {...options, async onStop(status,app) {
      log("override " + status);
      await app.stop();
      log("after native");
    }});
    process.kill(process.pid, "SIGTERM");
  `);
  expect(result.status, result.stderr).toBe(1);
  expect(result.stdout.trim().split("\n").slice(1)).toEqual([
    "override 143",
    "native",
    "after native",
    "first",
  ]);
  expect(result.stderr.match(/Stopping\.\.\./g)).toHaveLength(1);
  expect(result.stderr).toContain("resource failed");
  expect(result.stderr).not.toContain("timed out");
});

test.each(["startup", "signal"])("a stuck disposer is bounded during %s cleanup", async (phase) => {
  const result = await run(`
    try {
      await startServer(async resources => {
        resources.defer(() => new Promise(()=>{}));
        if (${phase === "startup"}) throw new Error("startup failed");
        return {app:new Elysia()};
      }, {...options,shutdownTimeoutMs:50});
      process.kill(process.pid,"SIGTERM");
    } catch (error) { log(error.message); }
  `);
  expect(result.status, result.stderr).toBe(phase === "startup" ? 0 : 143);
  expect(result.stderr).toContain("timed out after 50 ms (disposing application resources)");
  if (phase === "startup") expect(result.stdout).toContain("startup failed");
});

test.each(["loader", "modules", "auth"])(
  "SIGTERM during %s waits for startup code and never resumes the entry",
  async (phase) => {
    const result = await run(`
    await startServer(async resources => {
      resources.defer(() => log("disposed"));
      const phase = ${JSON.stringify(phase)};
      const interrupt = async () => {
        process.kill(process.pid, "SIGTERM");
        await Bun.sleep(60);
        log("finished disposed=" + resources.disposed);
      };
      if (phase === "loader") await interrupt();
      const app = new Elysia();
      if (phase === "modules") app.use(async instance => {
        await interrupt();
        return instance;
      });
      app.decorate("__prinpoAuthStartup", phase === "auth" ? interrupt : () => log("unexpected auth"));
      return {app};
    }, {...options,onStop:status => log("stop " + status)});
    log("entry resumed");
  `);
    expect(result.status, result.stderr).toBe(143);
    expect(result.stdout.trim().split("\n")).toEqual([
      "finished disposed=false",
      "stop 143",
      "disposed",
    ]);
    expect(result.stderr).not.toContain("timed out");
  },
);

test("SIGTERM cancels Jobs startup before waiting for its completion", async () => {
  const result = await run(`
    const cancelled = Promise.withResolvers();
    await startServer(async resources => {
      resources.defer(() => log("disposed"));
      const app = new Elysia().decorate("__prinpoJobsLifecycle", {
        async start() {
          process.kill(process.pid, "SIGTERM");
          await cancelled.promise;
          await Bun.sleep(25);
          log("startup ended");
        },
        close() { log("cancelled"); cancelled.resolve(); },
        shutdownTimeoutMs: 100,
      });
      return {app};
    }, options);
    log("entry resumed");
  `);
  expect(result.status, result.stderr).toBe(143);
  expect(result.stdout.trim().split("\n")).toEqual(["cancelled", "startup ended", "disposed"]);
  expect(result.stderr).not.toContain("timed out");
});

test("a stalled startup module shares the HTTP shutdown deadline", async () => {
  const result = await run(`
    await startServer(async () => ({
      app:new Elysia().use(async () => {
        process.kill(process.pid, "SIGTERM");
        await new Promise(() => {});
      })
    }), {...options,shutdownTimeoutMs:50});
    log("entry resumed");
  `);
  expect(result.status, result.stderr).toBe(143);
  expect(result.stdout.trim()).toBe("");
  expect(result.stderr).toContain("timed out after 50 ms (waiting for application startup)");
});
