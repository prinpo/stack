import { createJobs, defineJob, defineQueue, z } from "@prinpo/stack/jobs";
import { readWorkerLeases } from "@prinpo/stack/jobs/observer";
import { RedisClient } from "bun";
import { afterAll, beforeAll, expect, onTestFinished, test, vi } from "vite-plus/test";

import { redisUrl } from "../src/jobs/redis-url";
import { createWorkerRuntime } from "../src/jobs/runtime";
import { type TestRedis, testRedis } from "./test-utils/redis";

let redis: TestRedis;
let client: RedisClient;
beforeAll(async () => {
  redis = await testRedis();
  client = new RedisClient(redisUrl(redis.connection).href);
}, 60_000);
afterAll(async () => {
  client?.close();
  await redis?.close();
});

function fixture(handler = async (_data: string) => {}) {
  const prefix = crypto.randomUUID();
  const base = `${prefix}:work:`;
  const index = base + "stack:workers";
  const data = base + "stack:beats";
  const options = () => ({
    name: crypto.randomUUID(),
    connection: redis.connection,
    logging: false,
    prefix,
    queues: {
      work: defineQueue("work", {
        worker: { name: "test", concurrency: 2 },
        jobs: { echo: defineJob({ input: z.string(), handler: (job) => handler(job.data) }) },
      }),
    },
  });
  const producer = createJobs(options());
  onTestFinished(() => producer.close());
  function worker(setup?: () => Promise<void>) {
    const host = createWorkerRuntime(options(), "worker", undefined, {
      controller: new AbortController(),
      resources: new AsyncDisposableStack(),
      setup,
    });
    onTestFinished(() => host.close());
    return host;
  }
  async function expectWorkers(count: number) {
    await expect
      .poll(() => producer.client.work.health(), { timeout: 3000 })
      .toMatchObject({ ok: true, workers: count });
  }
  return { producer, worker, expectWorkers, prefix, base, index, data };
}

test("worker counts are queue-local and need no Redis connection metadata", async () => {
  const a = fixture();
  const b = fixture();
  const worker = a.worker();
  await Promise.all([a.producer.start(), b.producer.start(), worker.start()]);
  const observer = await a.producer.native("work").queue.getBackend().client;
  const denied = vi.fn(async () => {
    throw new Error("NOPERM");
  });
  observer.clientInfo = observer.clientList = observer.info = denied;
  await a.expectWorkers(1);
  expect(denied).not.toHaveBeenCalled();
  await b.expectWorkers(0);
  await worker.close();
  await a.expectWorkers(0);
  expect(await client.send("EXISTS", [a.index, a.data])).toBe(0);
});

// Only create ACL users in Redis instances owned by this suite.
test.skipIf(!!process.env.STACK_TEST_REDIS_URL)(
  "a read-only observer can see worker details without INFO, CLIENT or write access",
  async () => {
    const { worker, base, index, data } = fixture();
    await worker().start();
    await expect.poll(() => client.zcard(index)).toBe(1);
    const user = crypto.randomUUID();
    const password = crypto.randomUUID();
    const observer = new RedisClient(redisUrl(redis.connection).href);
    try {
      await client.send("ACL", [
        "SETUSER",
        user,
        "reset",
        "on",
        ">" + password,
        "~" + index,
        "~" + data,
        "+eval_ro",
        "+time",
        "+zcount",
        "+zrevrangebyscore",
        "+hstrlen",
        "+hget",
      ]);
      await observer.send("AUTH", [user, password]);
      await expect(observer.send("CLIENT", ["LIST"])).rejects.toThrow("NOPERM");
      await expect(observer.send("INFO", ["clients"])).rejects.toThrow("NOPERM");
      await expect(observer.send("SET", [index, "forbidden"])).rejects.toThrow("NOPERM");
      expect(await readWorkerLeases(observer, base, true)).toMatchObject({
        count: 1,
        workers: [{ name: "test", identity: { concurrency: 2 }, active: 0 }],
      });
      expect(await readWorkerLeases(observer, "other:work:", true)).toBeNull();
      await client.send("ACL", ["SETUSER", user, "resetkeys", "~" + index, "-hget", "-hstrlen"]);
      expect(await readWorkerLeases(observer, base, true)).toEqual({ count: 1, workers: [] });
      expect(await readWorkerLeases(observer, base)).toEqual({ count: 1, workers: [] });
    } finally {
      observer.close();
      await client.send("ACL", ["DELUSER", user]);
    }
  },
);

test("only consuming workers are visible through setup, pause, resume and graceful drain", async () => {
  const release = Promise.withResolvers<void>();
  const { producer, worker, expectWorkers, index, data, base } = fixture(async (value) => {
    if (value === "private-payload") await release.promise;
  });
  await producer.start();
  const host = worker(async () => {
    await expectWorkers(0);
    expect(await client.send("EXISTS", [index, data])).toBe(0);
  });
  onTestFinished(() => release.resolve());
  await host.start();
  await expectWorkers(1);
  const native = host.native("work").worker!;
  await native.pause();
  await expectWorkers(0);
  await native.resume();
  await expectWorkers(1);

  const work = producer.client.work;
  await work.run.echo("first", { timeoutMs: 2000, job: { removeOnComplete: true } });
  const job = await work.add.echo("private-payload");
  await expect.poll(() => job.getState()).toBe("active");
  const original = Number(await client.zscore(index, native.id));
  expect(original).toBeGreaterThan(0);
  // Wait for one real renewal, including work that disappeared from BullMQ history.
  await expect
    .poll(async () => Number(await client.zscore(index, native.id)), { timeout: 8000 })
    .toBeGreaterThan(original);
  for (const key of [index, data]) {
    const ttl = await client.pttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(15000);
  }
  expect(await readWorkerLeases(client, base, true)).toMatchObject({
    count: 1,
    workers: [{ active: 1, lastCompletedAt: expect.any(Number) }],
  });
  expect(await client.hget(data, native.id)).not.toContain("private-payload");
  const closed = host.close();
  await expectWorkers(0);
  expect(await job.getState()).toBe("active");
  release.resolve();
  await closed;
  expect(await job.getState()).toBe("completed");
}, 15_000);

test("SIGKILL leaves a lease that expires independently of another live replica", async () => {
  const { producer, worker, expectWorkers, prefix, index, data, base } = fixture();
  await producer.start();
  const survivor = worker();
  await survivor.start();
  await expectWorkers(1);
  const child = Bun.spawn(
    [
      "bun",
      "--no-env-file",
      "--eval",
      `
    import { createWorkerRuntime } from ${JSON.stringify(new URL("../src/jobs/runtime.ts", import.meta.url).href)};
    import { defineQueue } from "@prinpo/stack/jobs";
    const host = createWorkerRuntime({
      connection: JSON.parse(process.env.TEST_REDIS),
      prefix: process.env.TEST_PREFIX,
      queues: { work: defineQueue("work", { jobs: {} }) },
    });
    await host.start();
  `,
    ],
    {
      env: { ...process.env, TEST_REDIS: JSON.stringify(redis.connection), TEST_PREFIX: prefix },
      stdout: "ignore",
      stderr: "inherit",
    },
  );
  try {
    await expectWorkers(2);
  } finally {
    child.kill("SIGKILL");
    await child.exited;
  }
  const survivorId = survivor.native("work").worker!.id;
  const dead = (await client.zrange(index, 0, -1)).find((id) => id !== survivorId)!;
  expect(dead).toBeTruthy();
  // Simulate the deadline without sleeping for the entire lease. Observers
  // must ignore the stale entry without needing cleanup privileges.
  await client.send("ZADD", [index, "1", dead]);
  await expectWorkers(1);
  expect(await readWorkerLeases(client, base, true)).toMatchObject({
    count: 1,
    workers: [{ identity: { id: survivorId } }],
  });
  expect(await client.hget(data, dead)).toBeTruthy();
  await worker().start();
  await expectWorkers(2);
  expect(await client.zscore(index, dead)).toBeNull();
  expect(await client.hget(data, dead)).toBeNull();
}, 10_000);

test("large queues retain exact counts and return bounded, allowlisted details", async () => {
  const { producer, base, index, data, expectWorkers } = fixture();
  await producer.start();
  try {
    const [seconds] = await client.send("TIME", []);
    const expiry = String((Number(seconds) + 10) * 1000);
    const ids = Array.from({ length: 1001 }, () => crypto.randomUUID());
    const snapshot = (id: string) =>
      JSON.stringify({
        name: "test",
        identity: {
          id,
          started: 1,
          host: "worker",
          pid: 1,
          service: "",
          version: "",
          concurrency: 1,
        },
        active: 0,
        lastCompletedAt: null,
        lastFailedAt: null,
        payload: "private-payload",
      });
    await client.send("HSET", [data, ...ids.flatMap((id) => [id, snapshot(id)])]);
    await client.send("ZADD", [index, ...ids.flatMap((id) => [expiry, id])]);
    await expectWorkers(ids.length);
    const result = await readWorkerLeases(client, base, true);
    expect(result?.count).toBe(ids.length);
    expect(result?.workers).toHaveLength(100);
    expect(JSON.stringify(result)).not.toContain("private-payload");
  } finally {
    await client.send("DEL", [index, data]);
  }
});

test("losing the blocking consumer connection withdraws the lease until reconnect", async () => {
  // Occupy both slots so the fetch loop cannot reconnect before we inspect Redis.
  const release = Promise.withResolvers<void>();
  const handler = vi.fn(() => release.promise);
  const { producer, worker, expectWorkers } = fixture(handler);
  const host = worker();
  onTestFinished(() => release.resolve());
  await Promise.all([producer.start(), host.start()]);
  await expectWorkers(1);
  await Promise.all(["a", "b"].map((item) => producer.client.work.add.echo(item)));
  await expect.poll(() => handler.mock.calls.length).toBe(2);
  const backend = host.native("work").worker!.getBackend();
  const receiver = await backend.blockingClient;
  if (!receiver) throw new Error("Missing blocking connection");
  receiver.disconnect(false);
  await expectWorkers(0);
  expect((await backend.client).status).toBe("ready");
  await receiver.connect();
  await expectWorkers(1);
  release.resolve();
}, 10_000);

test.skipIf(!!process.env.STACK_TEST_REDIS_URL || !!process.env.STACK_TEST_REDIS_SERVER)(
  "a denied expiry cannot leave persistent worker metadata or bring down the consumer",
  async () => {
    const { prefix, index, data } = fixture();
    const username = crypto.randomUUID();
    const password = crypto.randomUUID();
    const errors: string[] = [];
    await client.send("ACL", [
      "SETUSER",
      username,
      "reset",
      "on",
      ">" + password,
      "~" + prefix + ":*",
      "+@all",
      "-pexpire",
    ]);
    const host = createWorkerRuntime({
      prefix,
      connection: { ...redis.connection, username, password },
      name: crypto.randomUUID(),
      queues: { work: defineQueue("work", { jobs: {} }) },
      onError: (error) => errors.push(error.message),
    });
    try {
      await host.start();
      await expect
        .poll(() => errors.slice())
        .toContainEqual(expect.stringContaining("heartbeat failed"));
      expect(host.native("work").worker!.isRunning()).toBe(true);
      expect(await client.send("EXISTS", [index, data])).toBe(0);
      expect(JSON.stringify(errors)).not.toContain(password);
    } finally {
      await host.close();
      await client.send("ACL", ["DELUSER", username]);
    }
  },
);
