import { createJobs, defineJob, defineQueue, z } from "@prinpo/stack/jobs";
import { RedisClient } from "bun";
import { spawnSync } from "node:child_process";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";

import type { Snapshot } from "../src/cli/jobs-dashboard/inspect";

import { redisTarget } from "../src/cli/jobs-dashboard/registry";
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

async function dashboard(remote = false) {
  const child = Bun.spawn(
    [...command, ...(remote ? ["--remote", "--env", "staging", "--payloads"] : [])],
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
    const origin = new URL(match[0]).origin;
    const get = (query = "", extra: Record<string, string> = {}) =>
      fetch(origin + "/snapshot" + query, {
        headers: { authorization: "Bearer " + match[1], ...extra },
      });
    return {
      get,
      origin,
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
    expect((await fetch(view.origin + "/snapshot")).status).toBe(401);
    expect((await view.get("", { origin: "https://other.example" })).status).toBe(403);
    expect((await view.get("", { host: "unexpected.example" })).status).toBe(403);
    expect((await fetch(view.origin + "/snapshot", { method: "POST" })).status).toBe(405);
    for (const query of [
      "?queue=2",
      "?state=unknown",
      "?page=-1",
      "?state=active&page=400",
      "?id=a:logs",
      "?id=" + "x".repeat(513),
    ])
      expect((await view.get(query)).status).toBe(400);
    const response = await view.get("?id=retained");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.text();
    expect(body).not.toContain("private-");
    expect(body).not.toContain(url);
    expect(JSON.parse(body)).toMatchObject({ job: { state: "wait" }, payloads: false });
    expect((await view.snapshot("?queue=1")).jobs).toEqual([]);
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
    expect(await keys()).toEqual(before);
    expect(await waiting.getState()).toBe("waiting");
    await waiting.remove();
  } finally {
    client.close();
    await producer.close();
  }
}, 15000);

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
    expect(data.queues[0].workers).toContainEqual(
      expect.objectContaining({ name: "report-worker" }),
    );
    expect(data.job?.events.some((event) => event.progress?.phase === "reading")).toBe(true);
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
