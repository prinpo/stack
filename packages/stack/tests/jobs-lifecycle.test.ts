import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";

import { createTestDirectory, stackCli } from "./test-utils/directory";
import { freePort } from "./test-utils/port";
import { type TestRedis, testRedis } from "./test-utils/redis";

let redis: TestRedis;
beforeAll(async () => {
  redis = await testRedis();
}, 60_000);
afterAll(() => redis?.close());

test("startup is idempotent and shutdown bounds active work while aborting its signal", () => {
  const source = `
import { createWorkerRuntime as createJobs } from ${JSON.stringify(new URL("../src/jobs/runtime.ts", import.meta.url).href)};
import { defineJob, defineQueue, z } from "@prinpo/stack/jobs";
let entered;
const active = new Promise(resolve => { entered = resolve; });
let aborted = false;
const queues = { work: defineQueue(${JSON.stringify(`shutdown-${crypto.randomUUID()}`)}, { jobs: {
  hold: defineJob({input:z.string(), handler:async (job,token,signal)=>{
    entered();
    await new Promise(resolve=>signal.addEventListener("abort",()=>{aborted=true;resolve();},{once:true}));
    return job.data;
  }})
}}) };
const runtime=createJobs({queues,connection:${JSON.stringify(redis.connection)},logging:false,shutdownTimeoutMs:50,onError:()=>{}});
await Promise.all([runtime.start(),runtime.start()]);
await runtime.client.work.add.hold("hello");
await active;
const start=Date.now();
await runtime.close();
await runtime.close();
console.log(JSON.stringify({aborted,elapsed:Date.now()-start}));
`;
  const result = spawnSync("bun", ["--no-env-file", "--eval", source], {
    encoding: "utf8",
    timeout: 3000,
  });
  expect(result.status, result.stdout + result.stderr + result.error?.message).toBe(0);
  const report = JSON.parse(result.stdout.trim());
  expect(report.aborted).toBe(true);
  expect(report.elapsed).toBeLessThan(1500);
});

test("unavailable Redis fails startup within its deadline and releases connection resources", () => {
  const source = `
import {createJobs,defineJob,defineQueue,z} from "@prinpo/stack/jobs";
const runtime=createJobs({connection:{host:"127.0.0.1",port:1},startupTimeoutMs:50,onError:()=>{},queues:{work:defineQueue("unavailable",{jobs:{echo:defineJob({input:z.string(),handler:async job=>job.data})}})}});
try{await runtime.start();throw new Error("Unexpected readiness");}catch(error){console.log(error.message);}
await runtime.close();
`;
  const result = spawnSync("bun", ["--no-env-file", "--eval", source], {
    encoding: "utf8",
    timeout: 2000,
  });
  expect(result.status, result.stdout + result.stderr + result.error?.message).toBe(0);
  expect(result.stdout).toMatch(/startup timeout|Connection.*closed|ECONNREFUSED/i);
});

test("standard backend startup registers shared jobs before listening and app stop closes them", async () => {
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  const port = address.port;
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  const source = `
import {Elysia,startServer} from "@prinpo/stack/server";
import {createJobsClient} from "@prinpo/stack/jobs/client";
import {jobsPlugin} from "@prinpo/stack/jobs/elysia";
import {defineJob,defineQueue,z} from "@prinpo/stack/jobs";
const queues={work:defineQueue(${JSON.stringify(`plugin-${crypto.randomUUID()}`)},{jobs:{echo:defineJob({input:z.string(),handler:async job=>({echo:job.data})})}})};
const setup=new Elysia({name:"test:setup"}).use(jobsPlugin({queues,connection:${JSON.stringify(redis.connection)}}));
const routes=new Elysia().use(setup).get("/echo",({jobs})=>jobs.work.add.echo("hello").then(async job=>({state:await job.getState()})));
const app=new Elysia().use(setup).use(routes);
await startServer(async()=>({app}),{env:{client:false}});
console.log(JSON.stringify(await (await app.handle(new Request("http://localhost/echo"))).json()));
await app.stop();
try{await createJobsClient().work.add.echo("closed");throw new Error("Unexpected registration");}catch(error){console.log(error.message);}
`;
  const result = spawnSync("bun", ["--no-env-file", "--eval", source], {
    encoding: "utf8",
    timeout: 3000,
    env: {
      ...process.env,
      NODE_ENV: "development",
      PORT: String(port),
      VARLOCK_TELEMETRY_DISABLED: "1",
    },
  });
  expect(result.status, result.stdout + result.stderr + result.error?.message).toBe(0);
  expect(result.stdout).toContain('"state":"waiting"');
  expect(result.stdout).toContain("not started");
});

test("managed development termination respects the profile's jobs grace period without resolving other credentials", async () => {
  const cwd = await createTestDirectory("jobs-dev");
  await mkdir(join(cwd, "src/server"), { recursive: true });
  await mkdir(join(cwd, "env/server"), { recursive: true });
  await writeFile(
    join(cwd, "env/server/.env.schema"),
    "# @redact=false @preventLeaks=false\n# ---\n# @dynamic @required\nUNRELATED=exec(`exit 97`)\n",
  );
  await writeFile(join(cwd, "env/server/.env.development"), "JOBS_SHUTDOWN_TIMEOUT_MS=3000\n");
  await writeFile(
    join(cwd, "src/server/index.ts"),
    `
process.on("SIGTERM",async()=>{await Bun.sleep(2300);console.log("drained");process.exit(0);});
console.log("ready");setInterval(()=>{},1000);
`,
  );
  const child = spawn("bun", ["--no-env-file", stackCli, "dev"], {
    cwd,
    env: { ...process.env, NO_COLOR: "1", VARLOCK_TELEMETRY_DISABLED: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  try {
    await expect.poll(() => output).toContain("ready");
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    await exited;
    expect(output).toContain("drained");
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await once(child, "exit");
    }
    await rm(cwd, { recursive: true, force: true });
  }
}, 10_000);

test.skipIf(Boolean(process.env.STACK_TEST_REDIS_URL))(
  "producer waits and resource cleanup stay bounded when Redis disappears after startup",
  async () => {
    const datastore = await testRedis();
    const source = `
import {createJobs,defineJob,defineQueue,z} from "@prinpo/stack/jobs";
const runtime=createJobs({queues:{work:defineQueue(${JSON.stringify(`outage-${crypto.randomUUID()}`)},{jobs:{echo:defineJob({input:z.string(),handler:async job=>job.data})}})},connection:${JSON.stringify(datastore.connection)},operationTimeoutMs:50,shutdownTimeoutMs:50,onError:()=>{}});
await runtime.start();console.log("ready");await Bun.stdin.text();
try{await runtime.client.work.add.echo("hello");}catch(error){console.log(error.message);}
await runtime.close();console.log("closed");
`;
    const child = spawn("bun", ["--no-env-file", "--eval", source], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    try {
      await expect.poll(() => output).toContain("ready");
      await datastore.close();
      child.stdin.end("continue");
      await expect.poll(() => output, { timeout: 2000 }).toContain("closed");
      // BullMQ's already scheduled connection-error retry timer can take five seconds to expire.
      try {
        await expect.poll(() => child.exitCode, { timeout: 7000 }).toBe(0);
      } catch (error) {
        throw new Error(output, { cause: error });
      }
      expect(output).toMatch(/enqueue timeout|Connection.*closed/i);
      expect(output).toContain("closed");
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await once(child, "exit");
      }
      await datastore.close();
    }
  },
  10_000,
);

test("standard signal shutdown exits within its budget even when a handler ignores cancellation", async () => {
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  const port = address.port;
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  const source = `
import {startJobsWorker,defineJob,defineQueue,z} from "@prinpo/stack/jobs";
let entered;const active=new Promise(resolve=>{entered=resolve;});
const queues={work:defineQueue(${JSON.stringify(`signal-${crypto.randomUUID()}`)},{jobs:{hold:defineJob({input:z.string(),handler:async job=>{entered();await Bun.sleep(10000);return job.data;}})}})};
const runtime=await startJobsWorker(async()=>({jobs:{queues,connection:${JSON.stringify(redis.connection)}}}));
await runtime.client.work.add.hold("hello");await active;process.kill(process.pid,"SIGTERM");
`;
  const result = spawnSync("bun", ["--no-env-file", "--eval", source], {
    encoding: "utf8",
    timeout: 4000,
    env: {
      ...process.env,
      NODE_ENV: "development",
      PORT: String(port),
      JOBS_SHUTDOWN_TIMEOUT_MS: "50",
      VARLOCK_TELEMETRY_DISABLED: "1",
    },
  });
  expect(result.status, result.stdout + result.stderr + result.error?.message).toBe(143);
});

test("a termination signal during worker startup closes acquired resources once", async () => {
  const cwd = await createTestDirectory("worker-interrupt");
  try {
    await writeFile(
      join(cwd, "worker.ts"),
      `
      import {startJobsWorker,defineQueue,defineJobContext,z} from "@prinpo/stack/jobs";
      const job=defineJobContext(async resources=>{
        resources.defer(()=>console.log("dependencies closed"));
        process.kill(process.pid,"SIGTERM");
        await Bun.sleep(50);
        return {};
      });
      await startJobsWorker(async()=>({jobs:{connection:${JSON.stringify(redis.connection)},queues:{work:defineQueue("startup-interrupt",{jobs:{test:job({input:z.string(),handler:job=>job.data})}})}}}));
    `,
    );
    const child = spawnSync("bun", ["--no-env-file", "worker.ts"], {
      cwd,
      encoding: "utf8",
      timeout: 3000,
    });
    expect(child.status, child.stderr).toBe(143);
    expect(child.stdout.trim().split("\n")).toEqual(["dependencies closed"]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

function runHost(source: string) {
  return spawnSync(
    "bun",
    [
      "--no-env-file",
      "--eval",
      `const connection = ${JSON.stringify(redis.connection)};\n${source}`,
    ],
    {
      encoding: "utf8",
      timeout: 4200,
      killSignal: "SIGKILL",
      env: { ...process.env, NODE_ENV: "development", VARLOCK_TELEMETRY_DISABLED: "1" },
    },
  );
}

test.each(["stalled", "delayed"])("worker cleanup owns resources during %s startup", (setup) => {
  const result = runHost(`
    import { startJobsWorker, defineJobContext, defineQueue, z } from "@prinpo/stack/jobs";
    const job = { input: z.string(), handler: job => job.data };
    const first = defineJobContext(resources => {
      resources.defer(() => console.log("first closed"));
      return {};
    })(job);
    const second = defineJobContext(async resources => {
      resources.defer(async () => {
        await Bun.sleep(20);
        console.log("second closed");
        if (${JSON.stringify(setup)} === "delayed") throw new Error("context cleanup failed");
      });
      process.kill(process.pid, "SIGTERM");
      await Bun.sleep(${setup === "stalled" ? 10000 : 100});
      return {};
    })(job);
    const third = defineJobContext(() => { console.log("late setup"); return {}; })(job);
    const queues = { work: defineQueue(crypto.randomUUID(), { jobs: {first, second, third} }) };
    await startJobsWorker(async () => ({ jobs: { queues, connection, shutdownTimeoutMs: 0 } }));
  `);
  expect(result.stdout.trim().split("\n"), result.stderr).toEqual([
    "second closed",
    "first closed",
  ]);
  expect(result.status, result.stderr).toBe(setup === "stalled" ? 143 : 1);
  if (setup === "delayed")
    expect(
      stripVTControlCharacters(result.stderr).match(/error: context cleanup failed/g),
    ).toHaveLength(1);
});

test("a rejecting infrastructure reporter cannot stop consumption", () => {
  const result = runHost(`
    import { startJobsWorker, defineJob, defineQueue, z } from "@prinpo/stack/jobs";
    const echo = defineJob({ input:z.string(), handler:job=>job.data });
    const queues = { work:defineQueue(crypto.randomUUID(), { jobs:{echo} }) };
    const runtime = await startJobsWorker(async () => ({jobs:{
      queues, connection, logging:false,
      onError: async error => { throw new Error("reporter failed for " + error.message); }
    }}));
    const {queue, worker} = runtime.native("work");
    queue.emit("error", new Error("queue"));
    worker.emit("error", new Error("worker"));
    console.log(await runtime.client.work.run.echo("processed", {timeoutMs:1000}));
    runtime.native("work").events.emit("error", new Error("events"));
    await runtime.close();
  `);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe("processed");
  for (const resource of ["queue", "worker", "events"])
    expect(result.stderr).toContain("reporter failed for " + resource);
});

test.each(["success", "failure"])(
  "HTTP shutdown retains the Jobs budget and producer close %s",
  (outcome) => {
    const result = runHost(`
    import {Elysia, startServer} from "@prinpo/stack/server";
    import {jobsPlugin} from "@prinpo/stack/jobs/elysia";
    import {createJobs, defineQueue} from "@prinpo/stack/jobs";
    const probe = Bun.serve({hostname:"127.0.0.1",port:0,fetch:()=>new Response()});
    process.env.PORT = String(probe.port);
    await probe.stop();
    const jobs = createJobs({connection, queues:{work:defineQueue(crypto.randomUUID(),{jobs:{}})}, shutdownTimeoutMs:50});
    const close = jobs.close;
    let closing;
    jobs.close = () => closing ??= close().then(() => {
      if (${JSON.stringify(outcome)} === "failure") throw new Error("producer cleanup failed");
    });
    const app = new Elysia().use(jobsPlugin(jobs));
    await startServer(async()=>({app}), {
      env:{client:false}, shutdownTimeoutMs:0,
      onStop:async(status,app)=>{
        await app.stop();
        process.exitCode = 0;
        await Bun.sleep(100);
        console.log("cleanup",status);
        await new Promise(()=>{});
      }
    });
    process.kill(process.pid,"SIGTERM");
  `);
    expect(result.status, result.stderr).toBe(outcome === "success" ? 143 : 1);
    if (outcome === "failure") expect(result.stderr).toContain("producer cleanup failed");
    expect(result.stdout).toContain("cleanup 143");
    expect(result.stderr).toContain("HTTP shutdown timed out after 2550 ms");
  },
);

test("a signal during application loading waits for the acquired Jobs cleanup budget", async () => {
  const result = runHost(`
    import {Elysia, startServer} from "@prinpo/stack/server";
    import {jobsPlugin} from "@prinpo/stack/jobs/elysia";
    import {defineQueue} from "@prinpo/stack/jobs";
    process.env.PORT = "${await freePort()}";
    await startServer(async () => {
      process.kill(process.pid, "SIGTERM");
      await Bun.sleep(100);
      const queues = { work:defineQueue(crypto.randomUUID(),{jobs:{}}) };
      return {app:new Elysia().use(jobsPlugin({connection,queues,shutdownTimeoutMs:50}))};
    }, {
      env:{client:false}, shutdownTimeoutMs:20,
      onStop:async(status)=>{
        await Bun.sleep(150);
        console.log("cleaned",status);
      }
    });
  `);
  expect(result.status, result.stderr).toBe(143);
  expect(result.stdout.trim()).toBe("cleaned 143");
  expect(result.stderr).not.toContain("timed out");
});

test("a signal joining an explicit worker close keeps its original grace and exit status", () => {
  const result = runHost(`
    import { startJobsWorker, defineQueue } from "@prinpo/stack/jobs";
    const queues = { work: defineQueue(crypto.randomUUID(), { jobs: {} }) };
    const runtime = await startJobsWorker(async ({ resources }) => {
      resources.defer(() => {
        process.emit("SIGINT");
        process.exitCode = 1;
        return new Promise(() => {});
      });
      return { jobs: { queues, connection, shutdownTimeoutMs: 150 } };
    });
    await runtime.close();
  `);
  expect(result.status, result.stderr).toBe(130);
  expect(result.stderr.trim()).toBe(
    "Jobs worker shutdown timed out after 2650 ms (worker drain and cleanup)",
  );
});

test("standalone producer cleanup caps the maximum budget and rejects without exiting", () => {
  const result = runHost(`
    import { createJobs, defineQueue } from "@prinpo/stack/jobs";
    const queues = { work: defineQueue(crypto.randomUUID(), { jobs: {} }) };
    const runtime = createJobs({ queues, connection, shutdownTimeoutMs: 2_147_483_647 });
    await runtime.start();
    runtime.native("work").queue.close = () => new Promise(() => {});
    // Advance the maximum timer instead of waiting nearly 25 days.
    const schedule = globalThis.setTimeout;
    globalThis.setTimeout = (callback, delay, ...args) => {
      if (delay >= 2_147_483_647) {
        console.log(delay);
        delay = 0;
      }
      return schedule(callback, delay, ...args);
    };
    try {
      await runtime.close();
    } catch (error) {
      console.log(error.name, error.operation, runtime.state);
    }
  `);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim().split("\n")).toEqual([
    "2147483647",
    "JobsTimeoutError cleanup closed",
  ]);
  expect(result.stderr).not.toContain("shutdown timed out");
});

test("a hung queue cannot mask a concurrent application cleanup failure", () => {
  const result = runHost(`
    import { startJobsWorker, Worker, defineQueue, JobsTimeoutError } from "@prinpo/stack/jobs";
    Worker.prototype.close = () => new Promise(() => {});
    await startJobsWorker(async ({ resources }) => {
      resources.defer(() => { throw new JobsTimeoutError("cleanup"); });
      return { jobs: {
        queues: { work: defineQueue(crypto.randomUUID(), { jobs: {} }) },
        connection, shutdownTimeoutMs: 0,
      }};
    });
    process.kill(process.pid, "SIGTERM");
  `);
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain("Jobs cleanup timeout");
  expect(result.stderr).toContain("Jobs worker shutdown timed out after 2500 ms");
});

test("a worker deadline preserves fatal status even if onError changes the exit code", () => {
  const result = runHost(`
    import {Worker, startJobsWorker, defineQueue} from "@prinpo/stack/jobs";
    Worker.prototype.run = async () => { throw new Error("consumer failed"); };
    Worker.prototype.close = () => new Promise(()=>{});
    const queues = { work:defineQueue(crypto.randomUUID(), {jobs:{}}) };
    await startJobsWorker(async()=>({jobs:{
      queues, connection, shutdownTimeoutMs:0, onError:()=>{process.exitCode=0;}
    }}));
  `);
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain("consumer failed");
  expect(result.stderr.match(/Jobs worker shutdown timed out.*/g)).toEqual([
    "Jobs worker shutdown timed out after 2500 ms (worker drain and cleanup)",
  ]);
});

test.each(["reject", "return"])(
  "a managed worker exits when consumer loops unexpectedly %s",
  (outcome) => {
    const result = runHost(`
    import {Worker, startJobsWorker, defineJobContext, defineQueue, z} from "@prinpo/stack/jobs";
    const failure = Promise.withResolvers();
    Worker.prototype.run = async function () {
      await failure.promise;
      if (${JSON.stringify(outcome)} === "reject") throw new Error("consumer crashed");
    };
    const job = defineJobContext(resources => {
      resources.defer(async () => {
        process.kill(process.pid, "SIGTERM");
        await Bun.sleep(40);
        console.log("disposed");
      });
      return {};
    })({input:z.string(),handler:job=>job.data});
    const queues = {
      first: defineQueue("primary",{jobs:{job}}),
      second: defineQueue("secondary",{jobs:{job}}),
    };
    const runtime = await startJobsWorker(async()=>({jobs:{
      queues, connection, logging:false, shutdownTimeoutMs:50,
      onError: error => console.log("reported",error.message)
    }}));
    for (const alias of Object.keys(queues)) runtime.native(alias).worker.on("closed",()=>console.log("closed",alias));
    setInterval(()=>{},1000);
    failure.resolve();
  `);
    expect(result.status, result.stdout + result.stderr + result.error?.message).toBe(1);
    expect(result.stdout.match(/disposed/g)).toHaveLength(1);
    expect(result.stdout).toContain("closed first");
    expect(result.stdout).toContain("closed second");
    expect(result.stdout.match(/reported/g)).toHaveLength(1);
    expect(result.stderr).toContain("primary");
    if (outcome === "reject") expect(result.stderr).toContain("consumer crashed");
  },
);

test("managed workers survive error events and job failures, then supervise a resumed loop", () => {
  const result = runHost(`
    import {startJobsWorker, defineJob, defineQueue, z, JobFailedError, Worker} from "@prinpo/stack/jobs";
    const queues = { work: defineQueue(crypto.randomUUID(), {jobs: {
      echo: defineJob({input:z.string(),handler:job=>{
        if (!job.data) throw new Error("empty input");
        return job.data;
      }}),
    }}) };
    const runtime = await startJobsWorker(async()=>({jobs:{
      queues, connection, logging:false,
      onError: error => console.log("reported",error.message)
    }}));
    const worker = runtime.native("work").worker;
    worker.emit("error", new Error("temporary Redis connection error"));
    const {echo} = runtime.client.work.run;
    try {
      await echo("", {timeoutMs:1000});
    } catch (error) {
      if (!(error instanceof JobFailedError)) throw error;
      console.log("job failed");
    }
    console.log(await echo("still processing", {timeoutMs:1000}));
    await worker.pause();
    console.log("paused");
    Worker.prototype.run = async () => { throw new Error("resumed loop failed"); };
    await worker.resume();
  `);
  expect(result.stdout, result.stderr).toContain("reported temporary Redis connection error");
  expect(result.stdout).toContain("job failed");
  expect(result.stdout).toContain("still processing");
  expect(result.stdout).toContain("paused");
  expect(result.stderr).toContain("resumed loop failed");
  expect(result.status).toBe(1);
});

test("signal shutdown ignores late consumer rejection and drains only once", () => {
  const result = runHost(`
    import {Worker, startJobsWorker, defineJob, defineQueue, z} from "@prinpo/stack/jobs";
    Worker.prototype.run = function () {
      return new Promise((_,reject) => this.once("paused",()=>reject(new Error("late rejection"))));
    };
    const queues = {work:defineQueue(crypto.randomUUID(),{jobs:{
      echo:defineJob({input:z.string(),handler:job=>job.data})
    }})};
    const runtime = await startJobsWorker(async()=>({jobs:{queues,connection}}));
    runtime.native("work").worker.on("closed",()=>console.log("closed"));
    process.kill(process.pid,"SIGINT");
  `);
  expect(result.status, result.stderr).toBe(130);
  expect(result.stdout.trim()).toBe("closed");
  expect(result.stderr).not.toContain("late rejection");
  expect(result.stderr).not.toContain("unexpectedly");
});
