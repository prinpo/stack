import { defineJob, defineQueue, startJobsWorker, z } from "@prinpo/stack/jobs";
import { RedisClient } from "bun";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { localDocker } from "../../scripts/release/services";
import { name, version } from "./package.json";

if (process.argv[2] !== version) throw new Error("Specify the version in package.json.");
if (!localDocker()) throw new Error("Dashboard validation requires a local Docker socket.");
const archive = resolve("prinpo-workers-dashboard-" + version + ".tgz");
const image = "prinpo/workers-dashboard:" + version;
const cwd = await mkdtemp(join(tmpdir(), "workers-consumer-"));
const env = { PATH: process.env.PATH, HOME: process.env.HOME };
function run(...cmd: string[]) {
  const result = Bun.spawnSync(cmd, { cwd, timeout: 60000 });
  assert.equal(result.exitCode, 0, result.stderr.toString());
  return result.stdout.toString().trim();
}
function docker(...args: string[]) {
  return run("docker", ...args);
}
function port(id: string, exposed: number) {
  return Number(
    docker("port", id, exposed + "/tcp")
      .split(":")
      .at(-1),
  );
}
async function eventually(check: () => Promise<boolean> | boolean) {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    if (await check()) return;
    await Bun.sleep(125);
  }
  throw new Error("Readiness timed out");
}
const origin = "https://workers.example.test";
const host = new URL(origin).host;
const password = crypto.randomUUID();
const settings = {
  WORKERS_QUEUES: "native:native,combined,idle:stack",
  WORKERS_PREFIX: "acme",
  WORKERS_ORIGIN: origin,
};

async function check(url: string) {
  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(url + path, { headers: { host, ...headers } });
  await eventually(async () => (await get("/ready").catch(() => null))?.status === 204);
  const browser = await (await get("/dashboard.js")).text();
  assert.ok(browser.length > 10000);
  assert.doesNotMatch(browser, /stack-jobs|Bearer /);
  for (const path of ["/", "/dashboard.css", "/prinpo-dark.svg", "/prinpo-light.svg"])
    assert.equal((await get(path)).status, 200);
  for (const site of ["same-site", "cross-site"]) {
    const navigation = {
      "sec-fetch-site": site,
      "sec-fetch-mode": "navigate",
      "sec-fetch-dest": "document",
    };
    assert.equal((await get("/", navigation)).status, 200);
    assert.equal((await get("/snapshot", navigation)).status, 403);
    assert.equal((await get("/", { ...navigation, "sec-fetch-dest": "iframe" })).status, 403);
    assert.equal((await get("/", { ...navigation, host: "other.example" })).status, 403);
  }
  const forbidden: Record<string, string>[] = [
    { host: "rebound.test" },
    { origin: "https://other.example" },
    { "sec-fetch-site": "same-site" },
  ];
  for (const headers of forbidden) assert.equal((await get("/snapshot", headers)).status, 403);
  assert.equal(
    (await fetch(url + "/actions", { method: "POST", headers: { host, origin } })).status,
    405,
  );
  assert.equal((await get("/actions")).status, 404);
  for (const query of ["queue=3", "state=wait&page=400", "holds=1&state=delayed", "id=a:logs"])
    assert.equal((await get("/snapshot?" + query)).status, 400);
  const response = await get("/snapshot?id=number&payloads=1&actions=true", {
    origin,
    authorization: "Basic dGVzdDp0ZXN0",
    cookie: "CF_Authorization=private-cookie",
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.has("access-control-allow-origin"), false);
  const text = await response.text();
  assert.doesNotMatch(text, /private-|observer|hiddenQueue/);
  assert.ok(!text.includes(password));
  const snapshot = JSON.parse(text);
  assert.equal((await get("/snapshot?scope=" + "0".repeat(64))).status, 409);
  assert.equal(snapshot.actions, false);
  assert.equal(snapshot.payloads, false);
  assert.equal(snapshot.database, 3);
  assert.equal(snapshot.queues.length, 3);
  assert.equal(snapshot.queues[0].workerCount, null);
  assert.equal(snapshot.queues[0].definitions, undefined);
  assert.equal(snapshot.queues[2].workerCount, 0);
  assert.equal(snapshot.heldCount, null);
  assert.equal(snapshot.job.progress.percent, 42);
  assert.equal(snapshot.job.events[0].progress.percent, 42);
  const progress = Object.fromEntries(
    snapshot.jobs.map((job: { id: string; progress: unknown }) => [job.id, job.progress]),
  );
  assert.equal(progress.string.phase, "Text update hidden");
  assert.equal(progress.boolean.phase, "false");
  assert.equal(progress.object.percent, 73);
  assert.equal(progress.zero.percent, 0);
  const mixed = await (await get("/snapshot?queue=1&id=in-flight")).json();
  assert.equal(mixed.job.state, "active");
  assert.equal(mixed.job.progress.percent, 25);
  assert.equal(mixed.queues[1].totals.active, 1);
  assert.equal(mixed.queues[1].workers[0].active, 0);
  assert.equal(mixed.queues[1].workerCount, 1);
  assert.equal(mixed.queues[1].workers[0].name, "stack-test");
  assert.equal(mixed.queues[1].telemetry, "mixed");
}

await using cleanup = new AsyncDisposableStack();
cleanup.defer(() => rm(cwd, { recursive: true, force: true }));
await Bun.write(
  join(cwd, "package.json"),
  JSON.stringify({ private: true, dependencies: { [name]: archive } }),
);
await Bun.write(join(cwd, "bunfig.toml"), 'env = false\n[install]\nauto = "disable"\n');
run("bun", "install", "--ignore-scripts", "--omit", "peer");
for (const pkg of ["react", "@prinpo/stack", "bullmq"])
  assert.ok(!existsSync(join(cwd, "node_modules", pkg)));
const bin = "./node_modules/.bin/workers-dashboard";
assert.equal(run(bin, "--version"), version);
const installed = join(cwd, "node_modules", name, "dist");
assert.match(await Bun.file(join(installed, "THIRD_PARTY_LICENSES")).text(), /Ilya Zhidkov/);
assert.doesNotMatch(
  await Bun.file(join(installed, "workers-dashboard.js")).text(),
  /redis\.call\("(?:HSET|ZADD|PEXPIRE)"|Bearer |"\/actions"/,
);
const network = "workers-" + crypto.randomUUID();
docker("network", "create", network);
cleanup.defer(() => {
  docker("network", "rm", network);
});
const redis = docker(
  "run",
  "-d",
  "--network",
  network,
  "--network-alias",
  "db",
  "-p",
  "127.0.0.1::6379",
  "redis:7.2-alpine",
);
cleanup.defer(() => {
  docker("rm", "-f", redis);
});
await eventually(() => docker("exec", redis, "redis-cli", "ping") === "PONG");
const endpoint = "127.0.0.1:" + port(redis, 6379);
const url = "redis://" + endpoint + "/3";
const admin = new RedisClient(url);
cleanup.defer(() => admin.close());
await admin.send("ACL", [
  "SETUSER",
  "observer",
  "reset",
  "on",
  ">" + password,
  "~acme:native:*",
  "~acme:combined:*",
  "~acme:idle:*",
  "+select",
  "+eval_ro",
  "+llen",
  "+lrange",
  "+lpos",
  "+zcard",
  "+zrange",
  "+zrevrange",
  "+zscore",
  "+zcount",
  "+type",
  "+hexists",
  "+hstrlen",
  "+hget",
  "+xrevrange",
  "+time",
  "+zrevrangebyscore",
]);
const observer = (host: string) => "redis://observer:" + password + "@" + host + "/3";
// Run an ordinary BullMQ producer in isolation, with no Stack dependency.
const native = await mkdtemp(join(tmpdir(), "bullmq-only-"));
cleanup.defer(() => rm(native, { recursive: true, force: true }));
await Bun.write(
  join(native, "package.json"),
  JSON.stringify({ private: true, dependencies: { bullmq: "6.9.11" } }),
);
await Bun.$`bun install --ignore-scripts`.cwd(native);
await Bun.write(
  join(native, "seed.ts"),
  `
import {Queue,Worker,createBunRedisClient} from "bullmq";
import {RedisClient} from "bun";
const raw=new RedisClient(${JSON.stringify(url)});
const connection=createBunRedisClient(raw,{lazyConnect:true});
for (const name of ["native","hiddenQueue"]) {
  const queue=new Queue(name,{connection,prefix:"acme"});
  for(const [jobId,value] of Object.entries({number:42,boolean:false,string:"private-text",object:{percent:73,phase:"private-phase",other:"private-value"},zero:0})){
    const job=await queue.add("work","private-input",{jobId});
    await job.log("private-log");
    await job.updateProgress(value);
  }
  await queue.close();
}
// Keep a real non-reporting consumer active alongside the Stack worker.
const combined = new Queue("combined",{connection,prefix:"acme"});
await combined.add("native-task","private-mixed-input",{jobId:"in-flight"});
const release = Promise.withResolvers();
const worker = new Worker("combined", async job => {
  await job.updateProgress(25);
  await release.promise;
}, {connection,prefix:"acme",name:"native-test"});
process.once("SIGTERM",async()=>{
  release.resolve();
  await worker.close();
  await combined.close();
  connection.disconnect();
  raw.close();
});
`,
);
const producer = Bun.spawn(["bun", "--no-env-file", "seed.ts"], {
  cwd: native,
  env,
  stderr: "inherit",
  timeout: 60000,
});
cleanup.defer(async () => {
  if (producer.exitCode === null) producer.kill("SIGTERM");
  await producer.exited;
});
await eventually(async () => (await admin.hget("acme:combined:in-flight", "progress")) === "25");
const worker = await startJobsWorker(async () => ({
  jobs: {
    prefix: "acme",
    connection: { url },
    logging: false,
    queues: {
      combined: defineQueue("combined", {
        worker: { name: "stack-test" },
        jobs: { work: defineJob({ input: z.string(), handler: () => 1 }) },
      }),
    },
  },
}));
cleanup.defer(() => worker.close());
await eventually(async () => (await admin.zcard("acme:combined:stack:workers")) === 1);
const before = await admin.send("DUMP", ["acme:native:meta"]);
const socket = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
const servicePort = socket.port;
socket.stop();
await Bun.write(join(cwd, "secret"), observer(endpoint) + "\n");
const service = Bun.spawn([bin], {
  cwd,
  env: {
    ...env,
    ...settings,
    WORKERS_PORT: String(servicePort),
    WORKERS_REDIS_URL_FILE: join(cwd, "secret"),
  },
  stdout: "pipe",
  stderr: "pipe",
  timeout: 60000,
});
cleanup.defer(() => {
  if (service.exitCode === null) service.kill("SIGKILL");
});
await check("http://127.0.0.1:" + servicePort);
service.kill("SIGTERM");
assert.equal(await service.exited, 0);
assert.ok(!(await new Response(service.stderr).text()).includes(password));
console.log("Installed executable passed");
const container = docker(
  "run",
  "-d",
  "--read-only",
  "--cap-drop=ALL",
  "--network",
  network,
  "--health-interval=1s",
  "-p",
  "127.0.0.1::7085",
  ...Object.entries({
    ...settings,
    WORKERS_HOST: "0.0.0.0",
    WORKERS_ALLOW_PLAINTEXT_REDIS: "true",
    WORKERS_REDIS_URL: observer("db:6379"),
  }).flatMap(([k, v]) => ["-e", k + "=" + v]),
  image,
);
cleanup.defer(() => {
  docker("rm", "-f", container);
});
assert.notEqual(docker("exec", container, "id", "-u"), "0");
for (const file of [
  "workers-dashboard.js",
  "dashboard.js",
  "dashboard.css",
  "THIRD_PARTY_LICENSES",
]) {
  const path = "dist/" + file;
  assert.equal(
    docker("exec", container, "sha256sum", path).split(" ")[0],
    Bun.SHA256.hash(await Bun.file(join(installed, file)).bytes(), "hex"),
  );
}
const dashboard = "http://127.0.0.1:" + port(container, 7085);
await check(dashboard);
await eventually(
  () => docker("inspect", "--format", "{{.State.Health.Status}}", container) === "healthy",
);
assert.equal(await admin.send("DUMP", ["acme:native:meta"]), before);
assert.equal(await admin.exists("acme:idle:meta"), false);
await worker.close();
const mixed = await (await fetch(dashboard + "/snapshot?queue=1", { headers: { host } })).json();
assert.equal(mixed.queues[1].workerCount, null);
assert.equal(mixed.queues[1].totals.active, 1);
await admin.send("ACL", ["SETUSER", "observer", "-eval_ro"]);
for (const path of ["/ready", "/snapshot"]) {
  const denied = await fetch(dashboard + path, { headers: { host } });
  assert.equal(denied.status, 503);
  assert.ok(!(await denied.text()).includes(password));
}
docker("stop", "-t", "8", container);
assert.equal(docker("inspect", "--format", "{{.State.ExitCode}}", container), "0");
console.log("Image passed");
