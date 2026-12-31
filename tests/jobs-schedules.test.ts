import { type QueueDefinition, createJobs, defineJob, defineQueue, z } from "@prinpo/stack/jobs";
import { createJobsClient } from "@prinpo/stack/jobs/client";
import { afterAll, afterEach, beforeAll, expect, test } from "vite-plus/test";

import { createWorkerRuntime } from "../src/jobs/runtime";
import { type TestRedis, testRedis } from "./test-utils/redis";

let redis: TestRedis;
const runtimes: { close(): Promise<void> }[] = [];
beforeAll(async () => {
  redis = await testRedis();
}, 60_000);
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()));
});
afterAll(() => redis?.close());

function runtime(work: QueueDefinition, mode: "worker" | "producer" | "check" = "worker") {
  const options = {
    connection: redis.connection,
    queues: { work },
    logging: false,
    name: crypto.randomUUID(),
  };
  const host = mode === "producer" ? createJobs(options) : createWorkerRuntime(options, mode);
  runtimes.push(host);
  return host;
}

const jobs = {
  echo: defineJob({ input: z.string().min(1).transform(Number), handler: (job) => job.data }),
  ping: defineJob({ input: z.boolean(), handler: (job) => job.data }),
};

test("schedule declarations follow job names, input types and mutually exclusive cadences", () => {
  defineQueue("types", {
    jobs,
    schedules: {
      valid: { job: "echo", input: "5", every: 30000 },
      // @ts-expect-error input is the schema input before transformation
      transformed: { job: "echo", input: 5, every: 30000 },
      // @ts-expect-error job names come from this queue
      missing: { job: "unknown", input: "5", every: 30000 },
      // @ts-expect-error wrong input for this job
      mismatch: { job: "ping", input: "5", every: 30000 },
      // @ts-expect-error exactly one trigger
      both: { job: "echo", input: "5", every: 30000, cron: "0 0 * * *" },
      // @ts-expect-error timezone applies only to cron
      timezone: { job: "ping", input: true, every: 30000, timezone: "UTC" },
    },
  });
});

test("concurrent replicas upsert the same native schedules before processing validated wire input", async () => {
  const received: unknown[] = [];
  const work = defineQueue(crypto.randomUUID(), {
    jobs: {
      echo: defineJob({
        input: z.string().transform(Number),
        defaults: { attempts: 2 },
        handler: async (job) => {
          received.push([
            job.data,
            job.native?.data,
            job.opts.attempts,
            await queue.getJobSchedulersCount(),
          ]);
        },
      }),
    },
    schedules: {
      hourly: { job: "echo", input: "42", every: 3600000 },
      monthly: {
        job: "echo",
        input: "1",
        cron: "0 1 1 * *",
        timezone: "Europe/Warsaw",
        options: { attempts: 3 },
      },
    },
  });
  const producer = runtime(work, "producer");
  await producer.start();
  const { queue } = producer.native("work");
  expect(await queue.getJobSchedulersCount()).toBe(0);
  const replicas = [runtime(work), runtime(work), runtime(work)];
  await Promise.all(replicas.map((worker) => worker.start()));
  await expect.poll(() => received).toEqual([[42, "42", 2, 2]]);
  expect(await queue.getJobSchedulersCount()).toBe(2);
  expect(await queue.getJobScheduler("hourly")).toMatchObject({ name: "echo", every: 3600000 });
  expect(await queue.getJobScheduler("monthly")).toMatchObject({
    name: "echo",
    pattern: "0 1 1 * *",
    tz: "Europe/Warsaw",
    template: { data: "1", opts: { attempts: 3 } },
  });
  expect(await queue.getDelayedCount()).toBe(2);
});

test("check and producers leave existing schedules untouched, real starts only retire explicit IDs", async () => {
  const work = defineQueue(crypto.randomUUID(), {
    jobs,
    schedules: { daily: { job: "echo", input: "42", cron: "30 12 * * *" } },
    retireSchedules: ["obsolete", "already-gone"],
  });
  const observer = runtime(defineQueue(work.name, { jobs }), "producer");
  await observer.start();
  const { queue } = observer.native("work");
  for (const id of ["daily", "obsolete", "external"])
    await queue.upsertJobScheduler(id, { pattern: "0 5 1 * *" }, { name: "ping", data: false });
  const original = await queue.getJobSchedulers();
  for (const mode of ["producer", "check"] as const) {
    const host = runtime(work, mode);
    await host.start();
    await host.close();
    expect(await queue.getJobSchedulers()).toEqual(original);
  }
  for (let i = 0; i < 2; i++) {
    const host = runtime(work);
    await host.start();
    await host.close();
    expect(await queue.getJobSchedulersCount()).toBe(2);
    expect(await queue.getJobScheduler("obsolete")).toBeUndefined();
    expect(await queue.getJobScheduler("external")).toMatchObject({ name: "ping" });
    expect(await queue.getJobScheduler("daily")).toMatchObject({
      name: "echo",
      pattern: "30 12 * * *",
      tz: "UTC",
    });
  }
});

test.each([
  { job: "missing", input: "5", every: 100 },
  { job: "echo", input: "", every: 100 },
  { job: "echo", input: "5", every: -1 },
  { job: "echo", input: "5", every: 0.1 },
  { job: "echo", input: "5", every: 100, cron: "0 5 * * *" },
  { job: "echo", input: "5", cron: "bad cron" },
  { job: "echo", input: "5", cron: "0 5 * * *", timezone: "unknown" },
  { job: "echo", input: "5", every: 100, options: { delay: 1 } },
])("rejects invalid schedules before any registration (%j)", async (invalid) => {
  const work = defineQueue(crypto.randomUUID(), {
    jobs,
    schedules: {
      valid: { job: "echo", input: "5", cron: "0 1 * * *" },
      invalid: invalid as never,
    },
  });
  const producer = runtime(work, "producer");
  await producer.start();
  for (const mode of ["worker", "check"] as const) {
    const host = runtime(work, mode);
    await expect(host.start()).rejects.toThrow();
    expect(host.state).toBe("closed");
    expect(host.signal.aborted).toBe(true);
    expect(await producer.native("work").queue.getJobSchedulersCount()).toBe(0);
  }
});

test("rejects ambiguous declarations, empty IDs and retirement conflicts", async () => {
  for (const id of ["", "x:y", "valid"]) {
    const work = defineQueue(crypto.randomUUID(), {
      jobs,
      schedules: { valid: { job: "echo", input: "1", every: 3600000 } },
      retireSchedules: [id],
    });
    await expect(runtime(work).start()).rejects.toThrow(/Schedule/);
  }
});

test("an interrupted asynchronous validator cannot register a schedule after closure", async () => {
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<boolean>();
  const work = defineQueue(crypto.randomUUID(), {
    jobs: {
      echo: defineJob({
        input: z.string().refine(() => {
          entered.resolve();
          return finish.promise;
        }),
        handler: (job) => job.data,
      }),
    },
    schedules: { daily: { job: "echo", input: "5", cron: "0 5 * * *" } },
  });
  const producer = runtime(work, "producer");
  await producer.start();
  const host = runtime(work);
  expect(host.state).toBe("idle");
  const started = expect(host.start()).rejects.toThrow("interrupted");
  await entered.promise;
  expect(host.state).toBe("starting");
  await host.close();
  finish.resolve(true);
  await started;
  expect(await producer.native("work").queue.getJobSchedulersCount()).toBe(0);
});

test("the local facade and direct typed client both expose bounded health", async () => {
  const work = defineQueue(crypto.randomUUID(), { jobs });
  const host = runtime(work, "producer");
  const client = createJobsClient<{ work: typeof work }>({ name: host.name });
  await expect(client.work.health()).rejects.toThrow("not started");
  await host.start();
  await client.work.add.echo("1");
  for (const queue of [client.work, host.client.work]) {
    expect(await queue.health({ timeoutMs: 1000 })).toMatchObject({
      ok: true,
      backlog: 1,
      workers: 0,
    });
  }
  await host.close();
  await expect(client.work.health()).rejects.toThrow("not started");
});

test("the native scheduler preserves validated JSON null inputs", async () => {
  const inputs: unknown[] = [];
  const work = defineQueue(crypto.randomUUID(), {
    jobs: {
      empty: defineJob({
        input: z.null(),
        handler: (job) => {
          inputs.push(job.data);
        },
      }),
    },
    schedules: { empty: { job: "empty", input: null, every: 60_000 } },
  });
  const host = runtime(work);
  await host.start();
  await expect.poll(() => inputs).toEqual([null]);
});
