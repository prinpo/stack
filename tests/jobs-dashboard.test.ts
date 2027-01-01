import { Queue, createJobs, defineJob, defineQueue, queueHealth, z } from "@prinpo/stack/jobs";
import { createApiClient } from "@prinpo/stack/query";
import { RedisClient } from "bun";
import { spawnSync } from "node:child_process";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";

import type { Snapshot } from "../src/cli/jobs-dashboard/client";
import type { App } from "../src/cli/jobs-dashboard/server/app";

import { redisTarget } from "../src/cli/jobs-dashboard/server/store";
import { createWorkerRuntime } from "../src/jobs/runtime";
import { createTestDirectory } from "./test-utils/directory";
import { type TestRedis, testRedis } from "./test-utils/redis";

const prefix = "dashboard-" + crypto.randomUUID();
const queue = defineQueue("reports", {
  worker: { name: "report-worker" },
  jobs: {
    export: defineJob({
      input: z.string(),
      phases: ["reading", "saving"],
      defaults: { attempts: 2 },
      handler: async (job) => {
        await job.updateProgress({ phase: "reading", percent: 10 });
        await job.native?.log("private-log");
        if (job.data === "private-error" && !job.attemptsMade) throw new Error(job.data);
        await job.updateProgress({ phase: "saving", percent: 97.5 });
        await Bun.sleep(5);
        await job.native?.log("finishing");
        return { text: job.data };
      },
    }),
  },
});
const command = ["bun", "--no-env-file", resolve("src/cli/main.ts"), "jobs", "dashboard"];
let redis: TestRedis;
let cwd: string;
let url: string;
beforeAll(async () => {
  redis = await testRedis();
  url = redisTarget(redis.connection, true).url;
  cwd = await createTestDirectory("dashboard");
  await mkdir(join(cwd, "src/server/jobs"), { recursive: true });
  await writeFile(
    join(cwd, "src/server/jobs/index.ts"),
    `
    import {defineJobContext,defineQueue,z} from "@prinpo/stack/jobs";
    const define = defineJobContext(()=>{throw Error("unexpected worker initialization")});
    const task = define({input:z.string(),phases:["reading","saving"],handler:()=>{}});
    export const jobs={
      prefix: process.env.APP_ENV === "staging" && process.env.NODE_ENV !== "production" ? "wrong" : "${prefix}",
      connection:${JSON.stringify(redis.connection)},
      queues:{ reports:defineQueue("reports",{jobs:{export:task}}),empty:defineQueue("empty",{jobs:{}}) },
    };
  `,
  );
}, 60000);
afterAll(async () => {
  await redis?.close();
  if (cwd) await rm(cwd, { recursive: true, force: true });
});

function env(remote = false) {
  return {
    ...process.env,
    APP_ENV: "development",
    VARLOCK_TELEMETRY_DISABLED: "1",
    STACK_JOBS_DASHBOARD_REDIS_URL: remote ? url : undefined,
  };
}

async function dashboard(remote = false, actions = false, port?: number) {
  const child = Bun.spawn(
    [
      ...command,
      ...(port === undefined ? [] : ["--port", String(port)]),
      ...(actions ? ["--actions"] : []),
      ...(remote ? ["--remote", "--env", "staging", "--payloads"] : []),
    ],
    { cwd, env: env(remote), stdout: "pipe", stderr: "pipe" },
  );
  try {
    let output = "";
    const reader = child.stdout.getReader();
    while (!output.includes("#")) {
      const { value, done } = await reader.read();
      if (done) throw new Error(await new Response(child.stderr).text());
      output += new TextDecoder().decode(value);
    }
    const match = /http:\/\/127\.0\.0\.1:\d+\/#([a-f0-9]{64})/.exec(output)!;
    const { origin, port: boundPort } = new URL(match[0]);
    const get = (query = "", extra: Record<string, string> = {}) =>
      fetch(origin + "/snapshot" + query, {
        headers: { authorization: "Bearer " + match[1], ...extra },
      });
    return {
      get,
      origin,
      api: createApiClient<App>(origin, {
        treaty: { headers: { authorization: "Bearer " + match[1], origin }, parseDate: false },
      }).api,
      port: Number(boundPort),
      fallbackFrom: /Port (\d+) is in use/.exec(output)?.[1],
      post: (body: unknown, headers: Record<string, string> = {}) =>
        fetch(origin + "/actions", {
          method: "POST",
          headers: {
            authorization: "Bearer " + match[1],
            origin,
            "content-type": "application/json",
            ...headers,
          },
          body: JSON.stringify(body),
        }),
      async snapshot(query = ""): Promise<Snapshot> {
        const response = await get(query);
        expect(response.status).toBe(200);
        return response.json();
      },
      async [Symbol.asyncDispose]() {
        child.kill();
        await child.exited;
      },
    };
  } catch (error) {
    child.kill();
    throw error;
  }
}

test("dashboards use the first free port from 7085 or the requested starting port", async () => {
  await using first = await dashboard();
  await using second = await dashboard();
  await using third = await dashboard();
  // Concurrent dev sessions can release a lower port between launches.
  expect(new Set([first.port, second.port, third.port]).size).toBe(3);
  for (const view of [first, second, third]) {
    expect(view.port).toBeGreaterThanOrEqual(7085);
    if (view.port !== 7085) expect(view.fallbackFrom).toBe("7085");
  }
  await third.snapshot();

  await using custom = await dashboard(false, false, 0);
  await using fallback = await dashboard(false, false, custom.port);
  expect(fallback.fallbackFrom).toBe(String(custom.port));
  expect(fallback.port).toBeGreaterThan(custom.port);
  for (let port = custom.port + 1; port < fallback.port; port++) {
    expect(() => {
      using probe = Bun.listen({ hostname: "127.0.0.1", port, socket: { data() {} } });
      return probe.port;
    }).toThrow(expect.objectContaining({ code: "EADDRINUSE" }));
  }
});

test("remote targets and alternate profiles require explicit consent without printing Redis credentials", () => {
  expect(() => redisTarget({}, true, "")).toThrow("empty");
  expect(() => redisTarget({ url: "redis://redis.example" }, false)).toThrow("--remote");
  expect(() => redisTarget({ url: "redis://redis.example" }, true)).toThrow("rediss");
  expect(() =>
    redisTarget({ url: "rediss://redis.example", tls: { rejectUnauthorized: false } }, true),
  ).toThrow("verification");
  expect(redisTarget({ url: "rediss://viewer:secret@redis.example/4" }, true)).toMatchObject({
    database: 4,
    transport: "TLS",
    redisUri: "rediss://••••:••••@redis.example/4",
  });
  expect(() => redisTarget({}, false, "redis://127.0.0.1")).toThrow("--remote");
  for (const args of [
    ["--env", "production"],
    ["--port", "65536"],
    ["--redis", "redis://viewer:secret@redis.example"],
  ]) {
    const result = spawnSync(command[0], [...command.slice(1), ...args], {
      cwd,
      env: env(),
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).not.toContain("secret");
  }
});

test("private dashboard reads neither payloads nor unrelated queues, and starts no producers or consumers", async () => {
  const producer = createJobs({
    name: crypto.randomUUID(),
    prefix,
    queues: { queue },
    connection: redis.connection,
    logging: false,
  });
  const client = new RedisClient(url);
  try {
    await producer.start();
    const waiting = await producer.client.queue.add.export("private-input", { jobId: "retained" });
    await waiting.log("private-log");
    const keys = () => client.send("KEYS", [prefix + ":*"]).then((keys: string[]) => keys.sort());
    const before = await keys();
    await using view = await dashboard();
    const denied = await fetch(view.origin + "/snapshot?page=-1");
    expect(denied.status).toBe(401);
    expect(denied.headers.get("cache-control")).toBe("no-store");
    expect((await view.get("", { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await view.get("", { origin: "https://other.example" })).status).toBe(403);
    expect((await view.get("", { host: "unexpected.example" })).status).toBe(403);
    expect((await fetch(view.origin + "/snapshot", { method: "POST" })).status).toBe(405);
    for (const query of [
      "?queue=2",
      "?range=2h",
      "?start=1000",
      "?start=1000&state=wait",
      "?start=NaN&state=failed",
      "?state=unknown",
      "?page=-1",
      "?state=active&page=400",
      "?id=a:logs",
      "?id=" + "ü".repeat(257),
      "?state=active&holds=1",
      "?page=1",
      "?id=" + "x".repeat(513),
    ])
      expect((await view.get(query)).status).toBe(400);
    const response = await view.get("?id=retained");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.text();
    expect(body).not.toContain("private-");
    expect((await view.post({})).status).toBe(405);
    expect(JSON.parse(body).redisUri).toBe(redisTarget(redis.connection, true).redisUri);
    for (const theme of ["light", "dark"])
      expect(
        (await fetch(view.origin + "/prinpo-" + theme + ".svg")).headers.get("content-type"),
      ).toContain("image/svg+xml");
    expect(JSON.parse(body)).toMatchObject({
      job: { state: "wait" },
      payloads: false,
      queues: [{ oldestWaiting: waiting.timestamp, paused: false }, { oldestWaiting: null }],
    });
    const empty = await view.snapshot("?queue=1");
    expect(empty.jobs).toEqual([]);
    expect(empty.queues[0].oldestWaiting).toBe(waiting.timestamp);
    expect(empty.activity.duration).toEqual({ sampleSize: 0, median: null, p95: null });
    expect(empty.activity.range).toBe("1h");
    expect(empty.activity.buckets).toHaveLength(30);
    expect(empty.activity.buckets.every((bucket) => !bucket.completed && !bucket.failed)).toBe(
      true,
    );
    expect((await view.snapshot("?id=gone")).job).toBeNull();

    await writeFile(
      join(cwd, "src/server/worker.ts"),
      `
      import {startJobsWorker,defineQueue,defineJob,z} from "@prinpo/stack/jobs";
      await startJobsWorker(async()=>({jobs:{prefix:"${prefix}",connection:${JSON.stringify(redis.connection)},queues:{
        reports:defineQueue("reports",{jobs:{export:defineJob({input:z.string(),handler:()=>42})}})
      }}}));
    `,
    );
    await symlink("src/server/worker.ts", join(cwd, "alias.ts"));
    await writeFile(join(cwd, "indirect.ts"), 'import "./src/server/worker";');
    await writeFile(
      join(cwd, "producer.ts"),
      'import {createJobs} from "@prinpo/stack/jobs"; import {jobs} from "./src/server/jobs"; await createJobs(jobs).start();',
    );
    for (const path of ["src/server/worker.ts", "alias.ts", "indirect.ts", "producer.ts"]) {
      const result = spawnSync(command[0], [...command.slice(1), "--registry", path], {
        cwd,
        env: env(),
        encoding: "utf8",
        timeout: 3000,
      });
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain("registry");
    }
    const status = jobsStatus();
    expect(status.status, status.stderr + status.stdout).toBe(0);
    expect(status.stdout).not.toContain("private-");
    expect(JSON.parse(status.stdout)).toMatchObject({
      ok: true,
      queues: [
        {
          alias: "reports",
          workers: 0,
          backlog: 1,
          waitingAgeMs: expect.any(Number),
          lastCompletedAt: null,
        },
        { alias: "empty", workers: 0, backlog: 0, waitingAgeMs: null },
      ],
    });
    expect(await producer.client.queue.health()).toMatchObject({
      ok: true,
      workers: 0,
      backlog: 1,
      paused: false,
      latencyMs: expect.any(Number),
      counts: { waiting: 1, completed: 0, failed: 0 },
    });
    expect(await keys()).toEqual(before);
    expect(await waiting.getState()).toBe("waiting");
    await waiting.remove();
  } finally {
    client.close();
    await producer.close();
  }
}, 15000);

test("activity counts retained finishes across pages and samples the latest 50 across both outcomes", async () => {
  const client = new RedisClient(url);
  const base = prefix + ":empty:";
  const keys = [base + "completed", base + "failed"];
  try {
    await using view = await dashboard();
    const now = Date.now();
    for (let i = 1; i <= 52; i++) {
      const finished = now - i * 100;
      const id = "finished-" + i;
      keys.push(base + id);
      await client.send("ZADD", [keys[i % 2], String(finished), id]);
      await client.send("HSET", [base + id, "name", "export", "processedOn", String(finished - i)]);
    }
    await client.send("ZADD", [keys[0], String(now - 30 * 60_000), "older"]);
    await client.send("ZADD", [keys[1], String(now - 6 * 60 * 60_000), "oldest"]);
    const recent = await view.snapshot("?queue=1&range=15m&state=active");
    expect(recent.jobs).toEqual([]);
    expect(recent.activity.range).toBe("15m");
    expect(recent.activity.duration).toEqual({ sampleSize: 50, median: 25.5, p95: 48 });
    expect(recent.activity.buckets[0].start).toBe(recent.time + 1 - 15 * 60_000);
    expect(recent.activity.buckets.at(-1)).toEqual({
      start: recent.time + 1 - 30_000,
      end: recent.time + 1,
      completed: 26,
      failed: 26,
    });
    const bucket = recent.activity.buckets.at(-1)!;
    const interval = "?queue=1&range=15m&state=failed&start=" + bucket.start;
    const first = await view.snapshot(interval);
    expect(first.interval).toEqual({ start: bucket.start, end: bucket.end, total: 26 });
    expect(first.jobs).toHaveLength(25);
    expect(first.jobs[0].id).toBe("finished-1");
    const last = await view.snapshot(interval + "&page=1");
    expect(last.jobs.map((job) => job.id)).toEqual(["finished-51"]);
    for (const [range, minutes, failures] of [
      ["1h", 60, 26],
      ["24h", 1440, 27],
    ] as const) {
      const { activity, time } = await view.snapshot("?queue=1&range=" + range);
      expect(activity.buckets[0].start).toBe(time + 1 - minutes * 60_000);
      expect(activity.buckets.reduce((sum, item) => sum + item.completed, 0)).toBe(27);
      expect(activity.buckets.reduce((sum, item) => sum + item.failed, 0)).toBe(failures);
    }
  } finally {
    await client.send("DEL", keys);
    client.close();
  }
});

test("remote observation follows a live worker across retries and atomic completion without mixing snapshots", async () => {
  const worker = createWorkerRuntime({
    prefix,
    queues: { queue },
    connection: redis.connection,
    logging: false,
  });
  try {
    await worker.start();
    await using view = await dashboard(true);
    const task = await worker.client.queue.add.export("private-error", { jobId: "retry" });
    await expect.poll(() => task.getState()).toBe("completed");
    const data = await view.snapshot("?id=retry");
    expect(await worker.client.queue.health()).toMatchObject({
      ok: true,
      workers: 1,
      backlog: 0,
      lastCompletedAt: data.job?.finished,
    });
    expect(data).toMatchObject({
      profile: "staging",
      remote: true,
      payloads: true,
      job: {
        attemptsStarted: 2,
        attemptsMade: 2,
        state: "completed",
        progress: { phase: "saving", percent: 97.5 },
        payload: {
          input: "private-error",
          output: { text: "private-error" },
          logs: ["private-log", "private-log", "finishing"],
        },
      },
    });
    expect(data.queues[0].workerCount).toBe(1);
    expect(JSON.parse(jobsStatus().stdout).queues[0].workers).toBe(1);
    expect(data.queues[0].workers).toContainEqual(
      expect.objectContaining({
        name: "report-worker",
        identity: expect.objectContaining({
          pid: process.pid,
          id: expect.any(String),
          host: expect.any(String),
          concurrency: 1,
        }),
      }),
    );
    expect(data.job?.events.some((event) => event.progress?.phase === "reading")).toBe(true);
    const duration = data.job!.finished - data.job!.started;
    expect(data.activity.duration).toEqual({ sampleSize: 1, median: duration, p95: duration });
    expect(data.activity.buckets.at(-1)).toMatchObject({ completed: 1, failed: 0 });
    for (let i = 0; i < 30; i++) {
      const current = await worker.client.queue.add.export("job-" + i);
      let result: Snapshot;
      do {
        result = await view.snapshot("?id=" + current.id);
        expect(result.jobs.find((item) => item.id === current.id)?.state).toBe(result.job?.state);
        expect(result.job?.events.some((event) => event.event === "completed")).toBe(
          result.job?.state === "completed",
        );
        if (result.job?.state === "wait") expect(result.job.payload?.logs).toEqual([]);
        if (result.job?.state === "active") expect(result.queues[0].totals.active).toBe(1);
      } while (result.job?.state !== "completed");
      expect(result.job.payload?.logs).toEqual(["private-log", "finishing"]);
      expect(result.job.finished).toBeGreaterThan(0);
      expect(result.job.payload?.output).toEqual({ text: "job-" + i });
    }
    expect((await view.snapshot("?state=completed")).jobs).toHaveLength(25);
    expect((await view.snapshot("?state=completed&page=1")).jobs).toHaveLength(6);
    const large = await worker.client.queue.add.export("x".repeat(70000), { delay: 60000 });
    const delayed = await view.snapshot("?state=delayed&id=" + large.id);
    expect(delayed.job?.payload?.input).toBe("[omitted: size limit]");
  } finally {
    await worker.close();
  }
}, 20000);

test("indirect production registry imports cannot start applications or run managed migrations", async () => {
  const root = await createTestDirectory("dashboard-production");
  try {
    const directory = join(root, "migrations/20261105000000_initial");
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "migration.sql"), "CREATE TABLE sentinel (id INTEGER);");
    await writeFile(
      join(root, "drizzle.config.ts"),
      `
      import { writeFileSync } from "node:fs";
      import { defineConfig } from "@prinpo/stack/database";
      writeFileSync("migration-sentinel","migration config evaluated");
      export default defineConfig({dialect:"sqlite",schema:"./schema.ts",dbCredentials:{url:"sqlite://sentinel.sqlite"}});
    `,
    );
    await writeFile(join(root, "schema.ts"), "export {};");
    await writeFile(
      join(root, "stack.config.ts"),
      `
      import {writeFileSync} from "node:fs";
      writeFileSync("startup-sentinel","startup policy loaded");
      export default { database:"managed" };
    `,
    );
    await writeFile(join(root, "registry.ts"), 'import "./indirect";');
    for (const startup of [
      "await startServer(async()=>{touch();throw Error()})",
      "await startFrontend()",
      `await import(${JSON.stringify(pathToFileURL(resolve("src/cli/preview-migrate.ts")).href)})`,
      "serveApp({listen:touch},{isProduction:false})",
      "await startJobs({decorator:{__prinpoJobsLifecycle:{start:touch}}})",
    ]) {
      await writeFile(
        join(root, "indirect.ts"),
        `
        import {startServer,startFrontend,serveApp} from "@prinpo/stack/server";
        import {startJobs} from "@prinpo/stack/jobs/elysia";
        import {writeFileSync} from "node:fs";
        const touch=()=>writeFileSync("startup-sentinel","started");
        if(process.env.NODE_ENV==="production" && process.env.APP_ENV==="production"){
          writeFileSync("entered","yes");
          ${startup};
        }
      `,
      );
      const result = spawnSync(
        command[0],
        [...command.slice(1), "--remote", "--env", "production", "--registry", "registry.ts"],
        {
          cwd: root,
          env: { ...env(true), _STACK_DATABASE_BUILT: "0" },
          encoding: "utf8",
          timeout: 5000,
        },
      );
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain("registry");
      expect(await Bun.file(join(root, "entered")).text()).toBe("yes");
      await rm(join(root, "entered"));
      for (const path of ["migration-sentinel", "sentinel.sqlite", "startup-sentinel"])
        expect(await Bun.file(join(root, path)).exists(), startup + " touched " + path).toBe(false);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20000);

test("job actions require consent, validate input, isolate jobs and preserve native scheduling", async () => {
  const producer = createJobs({
    name: crypto.randomUUID(),
    prefix,
    queues: { queue },
    connection: redis.connection,
    logging: false,
  });
  const client = new RedisClient(url);
  try {
    await producer.start();
    await using view = await dashboard(true, true);
    await using hidden = await dashboard(false, true);
    const task = await producer.client.queue.add.export("original", { jobId: "manage" });
    const other = await producer.client.queue.add.export("other", { jobId: "untouched" });
    const read = async (id = "manage") => (await view.snapshot("?id=" + id)).job!;
    const request = async (operation: string, id?: string) => {
      const job = await read(id);
      return {
        id: job.id,
        name: job.name,
        state: job.state,
        held: job.held,
        created: job.created,
        queue: 0,
        version: job.payload?.inputVersion,
        operation,
      };
    };
    const pause = await request("pause");
    expect((await view.post(pause, { origin: "" })).status).toBe(403);
    expect((await view.post(pause, { authorization: "" })).status).toBe(401);
    expect((await view.post(pause, { "content-type": "text/plain" })).status).toBe(415);
    expect((await view.post({ ...pause, queue: 100 })).status).toBe(400);
    const invalid = await view.post({ ...pause, unexpected: "private-value" });
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get("cache-control")).toBe("no-store");
    expect(await invalid.text()).not.toContain("private-value");
    expect((await view.post({ ...pause, created: pause.created - 1 })).status).toBe(409);
    expect((await view.post(pause)).status).toBe(200);
    expect((await view.post(pause)).status).toBe(409);
    expect(await read()).toMatchObject({ state: "delayed", held: true });
    const holds = await view.snapshot("?state=delayed&holds=1");
    expect(holds.heldCount).toBe(1);
    expect(holds.jobs.map((job) => job.id)).toEqual(["manage"]);
    expect(await task.getState()).toBe("delayed");
    expect(await other.getState()).toBe("waiting");
    const edit = { ...(await request("edit")), input: '"updated"' };
    expect((await hidden.post(edit)).status).toBe(403);
    expect((await view.post({ ...edit, input: "{}" })).status).toBe(422);
    expect((await view.post({ ...edit, held: false })).status).toBe(409);
    expect((await view.post(edit)).status).toBe(200);
    expect((await view.post(edit)).status).toBe(409);
    expect((await view.post({ ...edit, operation: "clone" })).status).toBe(409);
    expect((await read()).payload?.input).toBe("updated");
    const clone = await view.post({ ...(await request("clone")), input: '"copy"' });
    expect(clone.status).toBe(200);
    const { id } = await clone.json();
    expect(id).not.toBe(task.id);
    expect((await read(id)).payload?.input).toBe("copy");
    expect((await view.post(await request("resume"))).status).toBe(200);
    expect(await task.getState()).toBe("waiting");
    const delayed = await producer.client.queue.add.export("delayed", {
      jobId: "later",
      delay: 500000,
    });
    expect(
      (await view.post({ ...(await request("reschedule", "later")), minutes: 10 })).status,
    ).toBe(200);
    expect((await read("later")).delay).toBe(600000);
    expect((await view.post(await request("promote", "later"))).status).toBe(200);
    expect(await delayed.getState()).toBe("waiting");
    const priority = await producer.client.queue.add.export("priority", {
      jobId: "report-priority",
      priority: 4,
    });
    expect((await view.post(await request("pause", "report-priority"))).status).toBe(200);
    expect((await view.post(await request("resume", "report-priority"))).status).toBe(200);
    expect(await priority.getState()).toBe("prioritized");
    const base = prefix + ":reports:";
    await client.send("LREM", [base + "wait", "1", "manage"]);
    await client.send("ZADD", [base + "failed", String(Date.now()), "manage"]);
    await client.send("HSET", [
      base + "manage",
      "atm",
      "2",
      "ats",
      "2",
      "failedReason",
      "bad input",
    ]);
    expect((await hidden.post(await request("retry"))).status).toBe(200);
    expect(await read()).toMatchObject({ state: "wait", attemptsMade: 0, attemptsStarted: 0 });
    expect((await view.post(await request("pause"))).status).toBe(200);
    const worker = createWorkerRuntime({
      prefix,
      queues: { queue },
      connection: redis.connection,
      logging: false,
    });
    try {
      await worker.start();
      await expect.poll(() => other.getState()).toBe("completed");
      await expect.poll(() => priority.getState()).toBe("completed");
      expect(await task.getState()).toBe("delayed");
      expect((await view.post(await request("resume"))).status).toBe(200);
      await expect.poll(() => task.getState()).toBe("completed");
      expect((await read()).payload?.output).toEqual({ text: "updated" });
      expect((await view.post(await request("pause"))).status).toBe(409);
    } finally {
      await worker.close();
    }
  } finally {
    client.close();
    await producer.close();
  }
}, 20000);

test("Eden round-trips exact IDs and job changes without querying unrelated queues", async () => {
  const producer = createJobs({
    name: crypto.randomUUID(),
    prefix,
    queues: { queue },
    connection: redis.connection,
    logging: false,
  });
  const client = new RedisClient(url);
  const unrelated = prefix + ":empty:active";
  try {
    await producer.start();
    await using view = await dashboard(true, true);
    const id = "exact + & % ü";
    const input = "2026-01-02T03:04:05.000Z";
    const job = await producer.client.queue.add.export(input, { jobId: id });
    const { data } = await view.api.snapshot.get({ query: { queue: 0, page: 0, range: "1h", id } });
    expect(data?.job?.id).toBe(id);
    expect(data?.job?.payload?.input).toBe(input);
    // LLEN on this invalid index would fail a full dashboard read.
    await client.send("SET", [unrelated, "not a list"]);
    expect((await view.get()).status).toBe(503);
    const action = {
      queue: 0,
      id,
      name: "export",
      created: job.timestamp,
      state: "wait",
      held: false,
      operation: "clone",
      input: JSON.stringify(input),
      version: data?.job?.payload?.inputVersion ?? undefined,
    } as const;
    const clone = await view.api.actions.post(action);
    expect(clone.status).toBe(200);
    expect(clone.data?.id).not.toBe(id);
    expect((await producer.client.queue.getJob(clone.data!.id))?.data).toBe(input);
    await job.remove();
  } finally {
    await client.send("DEL", [unrelated]);
    client.close();
    await producer.close();
  }
});

function jobsStatus(...args: string[]) {
  return spawnSync(command[0], [...command.slice(1, -1), "status", "--json", ...args], {
    cwd,
    env: env(),
    encoding: "utf8",
    timeout: 5000,
  });
}

test("status conceals import and Redis errors and rejects consumer startup", async () => {
  await writeFile(
    join(cwd, "bad-redis.ts"),
    `
    console.error("private-secret");
    export const jobs = {
      queues: { q: { name: "q", jobs: {} } },
      connection: { url: "redis+unix:///missing/private-secret.sock" },
    };
  `,
  );
  await writeFile(
    join(cwd, "starts.ts"),
    `
    import {createJobs} from "@prinpo/stack/jobs";
    import {jobs} from "./src/server/jobs";
    await createJobs(jobs).start();
    export {jobs};
  `,
  );
  for (const file of ["bad-redis.ts", "starts.ts"]) {
    const status = jobsStatus("--registry", file, "--timeout-ms", "2500");
    expect(status.status, status.stderr).toBe(1);
    expect(JSON.parse(status.stdout)).toEqual({ ok: false, error: "unavailable" });
    expect(status.stderr).toBe("");
  }
});

test("worker ACL restrictions keep metrics available, and failed or stalled Redis reads are bounded", async () => {
  const native = new Queue("observer", { connection: redis.connection, prefix });
  try {
    const client = await native.getBackend().client;
    client.runCommand = async () => {
      throw new Error("NOPERM private-secret");
    };
    expect(await queueHealth(native)).toMatchObject({ ok: true, workers: null, backlog: 0 });
    client.llen = async () => {
      throw new Error("private-secret");
    };
    expect(await queueHealth(native)).toEqual({ ok: false, error: "unavailable" });
    client.llen = () => new Promise(() => {});
    expect(await queueHealth(native, { timeoutMs: 20 })).toEqual({ ok: false, error: "timeout" });
    await expect(queueHealth(native, { timeoutMs: 0 })).rejects.toThrow("timeoutMs");
  } finally {
    await native.close();
  }
});

test("dashboard lists native schedules without their input or template options", async () => {
  const native = new Queue("empty", { connection: redis.connection, prefix });
  try {
    await native.upsertJobScheduler(
      "nightly",
      { pattern: "0 2 * * *", tz: "Europe/Warsaw", limit: 10 },
      {
        name: "export",
        data: { password: "private-template" },
        opts: { backoff: { type: "private-option" } },
      },
    );
    await native.upsertJobScheduler("interval", { every: 60000 }, { name: "export" });
    await using view = await dashboard();
    const snapshot = await view.snapshot("?queue=1");
    expect(JSON.stringify(snapshot)).not.toContain("private-");
    expect(snapshot.schedulers?.total).toBe(2);
    expect(snapshot.schedulers?.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "nightly",
          name: "export",
          pattern: "0 2 * * *",
          timezone: "Europe/Warsaw",
          limit: 10,
          nextAt: expect.any(Number),
        }),
        expect.objectContaining({ id: "interval", every: 60000 }),
      ]),
    );
    expect((await view.snapshot()).schedulers?.total).toBe(0);
  } finally {
    await native.removeJobScheduler("nightly");
    await native.removeJobScheduler("interval");
    await native.close();
  }
});

test("jobs status excludes a worker running --check and the dashboard ignores legacy connections", async () => {
  const cli = resolve("src/cli/main.ts");
  const directory = join(cwd, "dist/server/src/server");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(cwd, "dist/manifest.json"),
    JSON.stringify({
      version: 3,
      frontend: false,
      backend: false,
      worker: true,
      database: false,
      config: { standalone: { entries: { queues: "src/server/jobs.ts" } } },
    }),
  );
  await writeFile(
    join(directory, "jobs.ts"),
    `
    import {defineQueue} from "@prinpo/stack/jobs";
    export const jobs={prefix:"${prefix}", connection:${JSON.stringify(redis.connection)},
      queues:{ reports:defineQueue("reports",{jobs:{}}) }};
  `,
  );
  await writeFile(
    join(directory, "worker.ts"),
    `
    import { startJobsWorker } from "@prinpo/stack/jobs";
    await startJobsWorker(()=>import("./jobs"),{
      preflight() {
        const status = Bun.spawnSync(["bun","--no-env-file",${JSON.stringify(cli)},"jobs","status","--entry","queues","--json"]);
        if (status.exitCode) throw new Error(status.stdout.toString());
        console.log("observed workers", JSON.parse(status.stdout.toString()).queues[0].workers);
      }
    });
  `,
  );
  const result = spawnSync("bun", ["--no-env-file", cli, "worker", "--check"], {
    cwd,
    env: env(),
    timeout: 6000,
    encoding: "utf8",
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("observed workers 0");
  const legacy = new RedisClient(url);
  try {
    await legacy.send("CLIENT", [
      "SETNAME",
      `${prefix}:${Buffer.from("reports").toString("base64")}:w:legacy`,
    ]);
    await using view = await dashboard();
    expect((await view.snapshot()).queues[0]).toMatchObject({ workerCount: 0, workers: [] });
    expect(JSON.parse(jobsStatus().stdout).queues[0].workers).toBe(0);
  } finally {
    legacy.close();
  }
}, 12000);
