import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";

import { WorkerResources } from "../src/jobs/resources";
import { type TestRedis, testRedis } from "./test-utils/redis";

let redis: TestRedis;
beforeAll(async () => {
  redis = await testRedis();
}, 60_000);
afterAll(() => redis?.close());

function runWorker(source: string, check = false) {
  return spawnSync(
    "bun",
    [
      "--no-env-file",
      "--eval",
      `
    import { startJobsWorker, defineJob, defineQueue, queueHealth, Queue, Worker, z } from "@prinpo/stack/jobs";
    const connection = ${JSON.stringify(redis.connection)};
    const name = crypto.randomUUID();
    ${source}
    console.log("caller received a ready worker");
  `,
    ],
    {
      encoding: "utf8",
      timeout: 4500,
      killSignal: "SIGKILL",
      env: {
        ...process.env,
        NODE_ENV: "development",
        VARLOCK_TELEMETRY_DISABLED: "1",
        _STACK_JOBS_CHECK: check ? "1" : "0",
      },
    },
  );
}

test("SIGTERM during handler loading cannot deliver a closed worker to caller code", () => {
  const result = runWorker(`
    const work = defineQueue(name, { jobs: { echo: defineJob({
      input: z.string(),
      async load(resources) {
        resources.defer(() => console.log("closed"));
        process.kill(process.pid, "SIGTERM");
        await Bun.sleep(100);
        return job => job.data;
      }
    }) } });
    await startJobsWorker(async () => ({ jobs: { connection, queues: { work } } }));
  `);
  expect(result.status, result.stderr).toBe(143);
  expect(result.stdout.trim()).toBe("closed");
});

test.each(["load", "preflight", "setup", "validation", "registration", "redis"])(
  "SIGINT during %s aborts startup and skips all later application code",
  (phase) => {
    const result = runWorker(`
      const phase = ${JSON.stringify(phase)};
      const hold = async () => {
        process.kill(process.pid, "SIGINT");
        await new Promise(() => {});
      };
      if (phase === "redis") Worker.prototype.waitUntilReady = hold;
      if (phase === "registration") Queue.prototype.removeJobScheduler = hold;
      const work = defineQueue(name, {
        jobs: { echo: defineJob({ input: z.string().refine(async () => {
          if (phase === "validation") await hold();
          return true;
        }), handler: () => console.log("consumed") }) },
        schedules: { echo: { job: "echo", input: "hello", every: 60000 } },
        retireSchedules: ["obsolete"]
      });
      await startJobsWorker(async ({ resources, signal }) => {
        resources.defer(() => console.log("closed", signal.aborted));
        if (phase === "load") await hold();
        return { jobs: { connection, queues: { work }, shutdownTimeoutMs: 0 } };
      }, {
        preflight: async () => { if (phase === "preflight") await hold(); },
        setup: async () => {
          if (phase === "setup") await hold();
          if (phase !== "registration") console.log("late setup");
        }
      });
    `);
    expect(result.status, result.stderr).toBe(130);
    expect(result.stdout.trim()).toBe("closed true");
  },
);

test.each(["worker loading", "preflight", "worker setup", "schedule registration"])(
  "%s is bounded, aborts and disposes resources on timeout",
  (phase) => {
    const result = runWorker(`
      const phase = ${JSON.stringify(phase)};
      const hold = () => new Promise(() => {});
      Queue.prototype.removeJobScheduler = hold;
      const work = defineQueue(name, { jobs: {}, retireSchedules: ["old"] });
      try {
        await startJobsWorker(async ({ resources, signal }) => {
          resources.defer(() => console.log("closed", signal.aborted));
          if (phase === "worker loading") await hold();
          return { jobs: { connection, queues: { work }, startupTimeoutMs: 250 } };
        }, {
          loadTimeoutMs: 500,
          preflight: async () => { if (phase === "preflight") await hold(); },
          setup: async () => { if (phase === "worker setup") await hold(); },
        });
      } catch (error) {
        console.log(error.name, error.operation);
        process.exit(0);
      }
    `);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim().split("\n")).toEqual(["closed true", "JobsTimeoutError " + phase]);
  },
);

test("check preflights and closes without queue metadata, schedules, setup, consumption or caller code", () => {
  const result = runWorker(
    `
    const work = defineQueue(name, {
      jobs: { echo: defineJob({ input: z.string(), handler: () => console.log("consumed") }) },
      schedules: { echo: { job: "echo", input: "hi", every: 10000 } },
      retireSchedules: ["old"]
    });
    const observer = new Queue(name, { connection, skipMetasUpdate: true });
    await startJobsWorker(async ({ resources }) => {
      resources.defer(async () => {
        console.log("version", await observer.getVersion(), "schedulers", await observer.getJobSchedulersCount());
        await observer.close();
      });
      return { jobs: { queues: { work }, connection } };
    }, {
      preflight: async ({ check }) => console.log("preflight", check, (await queueHealth(observer)).workers),
      setup: () => console.log("mutating setup"),
    });
  `,
    true,
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim().split("\n")).toEqual([
    "preflight true 0",
    "Jobs ready: work",
    "version null schedulers 0",
  ]);
});

test("real worker runs preflight and setup before consuming, with live state through close", () => {
  const result = runWorker(`
    const work = defineQueue(name, { jobs: {
      echo: defineJob({ input: z.string(), handler: job => console.log("handler", job.data) })
    } });
    const observer = new Queue(name, { connection, skipMetasUpdate: true });
    const runtime = await startJobsWorker(async ({ resources }) => {
      resources.defer(() => console.log("loader closed"));
      return { jobs: { connection, queues: { work }, logging: false } };
    }, {
      preflight: async ({ check }) => console.log("preflight", check, (await queueHealth(observer)).workers),
      setup: async ({ queue, resources, signal }) => {
        resources.defer(() => console.log("setup closed", signal.aborted));
        await queue("work").add("echo", "ok");
        await Bun.sleep(50);
        console.log("setup", (await queueHealth(observer)).workers);
      }
    });
    console.log(runtime.state, runtime.signal.aborted);
    await new Promise(resolve => runtime.native("work").worker.once("completed", resolve));
    console.log("workers", (await queueHealth(observer)).workers);
    await observer.close();
    const closed = runtime.close();
    console.log(runtime.state, runtime.signal.aborted);
    await closed;
    console.log(runtime.state);
    process.exit(0);
  `);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim().split("\n")).toEqual([
    "preflight false 0",
    "setup 0",
    "ready false",
    "handler ok",
    "workers 1",
    "closing true",
    "setup closed true",
    "loader closed",
    "closed",
  ]);
});

test("interrupting environment loading skips the application loader", () => {
  const result = runWorker(`
    const pending = startJobsWorker(async () => {
      console.log("late loader");
      return { jobs: { queues: {}, connection } };
    });
    process.emit("SIGTERM");
    await pending;
  `);
  expect(result.status, result.stderr).toBe(143);
  expect(result.stdout).toBe("");
});

test.each(["cleanup", "loader cleanup"])(
  "an application JobsTimeoutError for %s is a loader disposal failure",
  (operation) => {
    const result = runWorker(`
      import { JobsTimeoutError } from "@prinpo/stack/jobs";
      await startJobsWorker(async ({ resources }) => {
        resources.defer(() => { throw new JobsTimeoutError(${JSON.stringify(operation)}); });
        process.kill(process.pid, "SIGTERM");
        await new Promise(() => {});
      });
    `);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(`Jobs ${operation} timeout`);
    expect(result.stderr).not.toContain("shutdown timed out");
    expect(result.stdout).toBe("");
  },
);

test("resource observation preserves native disposal order and the full error chain", async () => {
  const calls: string[] = [];
  const resources = new WorkerResources();
  const first = new Error("first");
  const last = new Error("last");
  const resource = {
    [Symbol.asyncDispose]: async function () {
      expect(this).toBe(resource);
      calls.push("use");
      throw last;
    },
  };
  expect(resources.use(resource)).toBe(resource);
  expect(
    resources.adopt("adopt", (value) => {
      calls.push(value);
      expect(resources.pendingFailures).toEqual([first]);
    }),
  ).toBe("adopt");
  resources.defer(() => {
    calls.push("defer");
    throw first;
  });
  await expect(resources.disposeAsync()).rejects.toMatchObject({ error: last, suppressed: first });
  expect(resources.pendingFailures).toEqual([]);
  await resources.disposeAsync();
  expect(calls).toEqual(["defer", "adopt", "use"]);
  expect(() => resources.use(resource)).toThrow(ReferenceError);
});

test.each(["loader", "worker"])(
  "a stalled %s disposer preserves earlier errors on the same stack",
  (phase) => {
    const result = runWorker(`
      import { JobsTimeoutError } from "@prinpo/stack/jobs";
      await startJobsWorker(async ({ resources }) => {
        resources.defer(() => new Promise(() => {}));
        resources.adopt("cleanup", async operation => { throw new JobsTimeoutError(operation); });
        resources.use({ [Symbol.dispose]() { throw new Error("sync failure"); } });
        resources.defer(() => { throw new Error("first failure"); });
        if (${phase === "loader"}) {
          process.kill(process.pid, "SIGTERM");
          await new Promise(() => {});
        }
        return {jobs:{queues:{work:defineQueue(name,{jobs:{}})},connection,shutdownTimeoutMs:0}};
      });
      process.kill(process.pid, "SIGTERM");
      await new Promise(() => {});
    `);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toMatch(/first failure[\s\S]*sync failure[\s\S]*Jobs cleanup timeout/);
    expect(result.stderr).toContain("Jobs worker shutdown timed out after 2500 ms");
  },
);

test.each(["loader", "preflight"])(
  "a signal during cleanup preserves an earlier %s failure",
  (phase) => {
    const result = runWorker(`
      await startJobsWorker(async ({ resources }) => {
        resources.defer(async () => {
          process.emit("SIGTERM");
          console.log("disposed");
        });
        if (${phase === "loader"}) throw new Error("loader failed first");
        return { jobs: { queues: { work: defineQueue(name, {jobs:{}}) }, connection } };
      }, {preflight() { throw new Error("preflight failed first"); }});
    `);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(`${phase} failed first`);
    expect(result.stdout.trim()).toBe("disposed");
  },
);

test("a signal during check cleanup awaits disposal exactly once and wins over success", () => {
  const result = runWorker(
    `
    await startJobsWorker(async ({resources}) => {
      resources.defer(async () => {
        process.kill(process.pid, "SIGINT");
        await Bun.sleep(50);
        console.log("closed");
      });
      return { jobs: { queues: { work: defineQueue(name, {jobs:{}}) }, connection } };
    });
  `,
    true,
  );
  expect(result.status, result.stderr).toBe(130);
  expect(result.stdout.trim().split("\n")).toEqual(["Jobs ready: work", "closed"]);
});

test.each([0, undefined])(
  "a signal during stuck check cleanup keeps the original deadline (grace %s)",
  (shutdownTimeoutMs) => {
    const result = runWorker(
      `
      await startJobsWorker(async ({resources}) => {
        resources.defer(async () => {
          process.kill(process.pid, "SIGTERM");
          await new Promise(() => {});
        });
        return { jobs: { queues: { work: defineQueue(name, {jobs:{}}) }, connection, shutdownTimeoutMs: ${shutdownTimeoutMs} } };
      }, {
        preflight() {
          // Observe the actual timer count without imposing a wall-clock tolerance on CI.
          const schedule = globalThis.setTimeout;
          globalThis.setTimeout = (callback, delay, ...args) => {
            if (delay === 2500) console.log("deadline armed");
            return schedule(callback, delay, ...args);
          };
        },
      });
    `,
      true,
    );
    expect(result.status, result.stderr).toBe(143);
    expect(result.stdout.match(/deadline armed/g)).toHaveLength(1);
    expect(result.stderr.trim()).toBe(
      "Jobs worker shutdown timed out after 2500 ms (worker drain and cleanup)",
    );
  },
);

test.each(["drain", "cancel"])(
  "signal shutdown separates the host signal from attempt %s",
  (outcome) => {
    const result = runWorker(`
    const drain = ${outcome === "drain"};
    const active = Promise.withResolvers();
    const finish = Promise.withResolvers();
    const work = defineQueue(name, { jobs: {
      hold: defineJob({ input: z.string(), async handler(job, token, signal) {
        active.resolve();
        signal.addEventListener("abort", () => {
          console.log("attempt aborted");
          finish.resolve();
        });
        await finish.promise;
        return job.data;
      } })
    } });
    const runtime = await startJobsWorker(async ({ resources, signal }) => {
      resources.defer(() => console.log("disposed"));
      signal.addEventListener("abort", () => {
        console.log("host aborted");
        if (drain) finish.resolve();
      });
      return {jobs:{queues:{work},connection,logging:false,shutdownTimeoutMs:drain ? 1500 : 50}};
    });
    runtime.native("work").worker.on("completed", () => console.log("completed"));
    await runtime.client.work.add.hold("work");
    await active.promise;
    process.kill(process.pid, "SIGTERM");
    await new Promise(() => {});
  `);
    expect(result.status, result.stderr).toBe(143);
    expect(result.stdout.trim().split("\n")).toEqual([
      "host aborted",
      outcome === "drain" ? "completed" : "attempt aborted",
      "disposed",
    ]);
  },
);
