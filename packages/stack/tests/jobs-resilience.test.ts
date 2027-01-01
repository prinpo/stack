import { type WorkerSettings, createJobs, defineJob, defineQueue, z } from "@prinpo/stack/jobs";
import { afterAll, beforeAll, expect, onTestFinished, test, vi } from "vite-plus/test";

import { createWorkerRuntime } from "../src/jobs/runtime";
import { type TestRedis, testRedis } from "./test-utils/redis";
import { redisProxy } from "./test-utils/redis-proxy";

let redis: TestRedis;
beforeAll(async () => {
  redis = await testRedis();
}, 60_000);
afterAll(() => redis?.close());

function deployment(settings: WorkerSettings = {}) {
  const queue = crypto.randomUUID();
  // v2 accepts the old wire format throughout a rolling deployment.
  const legacy = z.string();
  const current = legacy.or(z.object({ text: z.string() }).transform(({ text }) => text));
  const options = (
    version: "producer" | "v1" | "v2",
    beforeResult?: (signal?: AbortSignal) => Promise<void>,
  ) => ({
    name: crypto.randomUUID(),
    connection: redis.connection,
    logging: false,
    startupTimeoutMs: 3000,
    operationTimeoutMs: 2000,
    shutdownTimeoutMs: 3000,
    queues: {
      work: defineQueue(queue, {
        worker: { name: version, ...settings },
        jobs: {
          echo: defineJob({
            input: version === "v2" ? current : legacy,
            handler: async (job, _token, signal) => {
              await beforeResult?.(signal);
              return { version, value: job.data, attempt: job.attemptsStarted };
            },
          }),
        },
      }),
    },
  });
  const producer = createJobs(options("producer"));
  onTestFinished(() => producer.close());
  return { producer, options };
}

function holdAttempt() {
  const release = Promise.withResolvers<void>();
  onTestFinished(() => release.resolve());
  const handler = vi.fn(async (signal?: AbortSignal) => {
    signal?.addEventListener("abort", () => release.resolve(), { once: true });
    await release.promise;
  });
  async function started() {
    await expect.poll(() => handler.mock.calls.length, { timeout: 3000 }).toBe(1);
    const [signal] = handler.mock.calls[0];
    if (!signal) throw new Error("Missing attempt signal");
    return signal;
  }
  return { handler, started, release: release.resolve };
}

test("an active attempt persists its result after Redis reconnects and the worker keeps consuming", async () => {
  const { producer, options } = deployment({ runRetryDelay: 100 });
  const proxy = await redisProxy(redis.connection);
  onTestFinished(() => proxy.close());
  const active = holdAttempt();
  const failed = vi.fn();
  const worker = createWorkerRuntime(
    { ...options("v1", active.handler), connection: proxy.connection, onError: () => {} },
    "worker",
    failed,
  );
  onTestFinished(() => worker.close());
  await Promise.all([producer.start(), worker.start()]);
  const work = producer.client.work;
  const job = await work.add.echo("in flight");
  await active.started();

  const client = await worker.native("work").worker!.getBackend().client;
  // Simulate Redis losing the ephemeral registry during a disconnect. The
  // reconnect listener should restore it before the next five-second renewal.
  const queue = producer.native("work").queue;
  const observer = await queue.getBackend().client;
  await expect.poll(() => work.health()).toMatchObject({ workers: 1 });
  await observer.del(queue.toKey("stack:workers"), queue.toKey("stack:beats"));
  const events: string[] = [];
  client.once("close", () => {
    events.push("close");
    // Finish the handler while the worker still cannot persist the outcome.
    active.release();
  });
  client.once("ready", () => events.push("ready"));
  proxy.interrupt();
  await expect.poll(() => events, { timeout: 5000 }).toEqual(["close", "ready"]);
  await expect
    .poll(() => work.inspect.echo(job.id!), { timeout: 3000 })
    .toMatchObject({
      state: "completed",
      result: { version: "v1", value: "in flight", attempt: 1 },
    });
  await expect(work.run.echo("next", { timeoutMs: 3000 })).resolves.toEqual({
    version: "v1",
    value: "next",
    attempt: 1,
  });
  await expect.poll(() => work.health(), { timeout: 2500 }).toMatchObject({ workers: 1 });
  expect(active.handler).toHaveBeenCalledTimes(2);
  expect(failed).not.toHaveBeenCalled();
}, 15_000);

test("overlapping versions process the backlog while the retiring worker drains its active attempt", async () => {
  const { producer, options } = deployment();
  const active = holdAttempt();
  const retiring = createWorkerRuntime(options("v1", active.handler));
  const replacement = createWorkerRuntime(options("v2"));
  onTestFinished(() => retiring.close());
  onTestFinished(() => replacement.close());
  await Promise.all([producer.start(), retiring.start()]);
  const work = producer.client.work;
  const first = await work.add.echo("first");
  const signal = await active.started();
  const backlog = await retiring.client.work.add.echo("queued by v1");
  await replacement.start();
  await expect
    .poll(() => work.inspect.echo(backlog.id!), { timeout: 3000 })
    .toMatchObject({
      state: "completed",
      result: { version: "v2", value: "queued by v1", attempt: 1 },
    });

  await expect.poll(() => work.health()).toMatchObject({ workers: 2 });
  const drained = vi.fn();
  const closed = retiring.close().then(drained);
  await expect(work.run.echo("during drain", { timeoutMs: 2000 })).resolves.toMatchObject({
    version: "v2",
    value: "during drain",
  });
  await expect.poll(() => work.health()).toMatchObject({ workers: 1 });
  expect(drained).not.toHaveBeenCalled();
  expect(await first.getState()).toBe("active");
  active.release();
  await closed;
  expect(signal.aborted).toBe(false);
  expect(active.handler).toHaveBeenCalledTimes(1);
  expect(await work.inspect.echo(first.id!)).toMatchObject({
    state: "completed",
    result: { version: "v1", value: "first", attempt: 1 },
  });
  await expect(
    replacement.client.work.run.echo({ text: "after drain" }, { timeoutMs: 2000 }),
  ).resolves.toMatchObject({
    version: "v2",
    value: "after drain",
  });
}, 10_000);

test("grace expiry aborts the active attempt and a replacement recovers it after lock expiry", async () => {
  // Both workers share the queue's stalled-check key, including its initial TTL.
  const { producer, options } = deployment({ lockDuration: 1000, stalledInterval: 200 });
  const active = holdAttempt();
  const grace = 200;
  const retiring = createWorkerRuntime({
    ...options("v1", active.handler),
    shutdownTimeoutMs: grace,
  });
  const replacement = createWorkerRuntime(options("v2"));
  onTestFinished(() => retiring.close());
  onTestFinished(() => replacement.close());
  await Promise.all([producer.start(), retiring.start()]);
  const work = producer.client.work;
  const job = await work.add.echo("recover");
  const signal = await active.started();
  expect(signal.aborted).toBe(false);
  const start = performance.now();
  let abortedAfter = 0;
  signal.addEventListener(
    "abort",
    () => {
      abortedAfter = performance.now() - start;
    },
    { once: true },
  );
  await retiring.close();
  expect(signal.aborted).toBe(true);
  expect(abortedAfter).toBeGreaterThanOrEqual(grace - 10);
  expect(performance.now() - start).toBeLessThan(2000);
  expect(await work.inspect.echo(job.id!)).toMatchObject({ state: "pending" });

  await replacement.start();
  await expect
    .poll(() => work.inspect.echo(job.id!), { timeout: 5000 })
    .toMatchObject({
      state: "completed",
      result: { version: "v2", value: "recover", attempt: 2 },
    });
}, 10_000);
