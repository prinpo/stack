import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { expect, test } from "vite-plus/test";

import { createTestDirectory } from "./test-utils/directory";
import { freePort } from "./test-utils/port";

const cli = ["--no-env-file", resolve("src/cli/main.ts"), "dev", "--workspace"];
const manifest = (name: string, dev = "stack dev") =>
  JSON.stringify({
    name,
    dependencies: { "@prinpo/stack": "catalog:" },
    scripts: { dev, pre: "printf '%s' \"$APP_ENV\" >> pre.log", post: "echo clean >> post.log" },
  });
const hooks = 'export default { scripts: { dev: { pre: "pre", post: "post" } } };';
const backend = (value: string) => `
  console.log("ordinary app output");
  Bun.serve({hostname: process.env.HOST, port: Number(process.env.PORT), reusePort:false,
    fetch(){return new Response("${value}:"+process.pid)}
  });
`;
const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1", VARLOCK_TELEMETRY_DISABLED: "1" };
for (const key of Object.keys(env))
  if (/^(?:_+VARLOCK|NODE_ENV$|APP_ORIGIN$|APP_ENV$|HOST$|PORT$|PORTLESS_URL$)/.test(key))
    delete env[key];

async function fixture(files: Record<string, string>) {
  const cwd = await createTestDirectory("workspace-dev");
  for (const [file, source] of Object.entries({
    "package.json": JSON.stringify({ workspaces: ["apps/*", "packages/*", "!apps/excluded"] }),
    ...files,
  })) {
    const path = join(cwd, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, source);
  }
  return {
    cwd,
    async [Symbol.asyncDispose]() {
      await rm(cwd, { recursive: true, force: true });
    },
  };
}

interface Event {
  app: string;
  event: string;
  area?: string;
  pid?: number;
  origin: string;
  backend?: string;
  code?: number;
}
function launch(cwd: string, args: string[] = [], overrides: NodeJS.ProcessEnv = {}) {
  const child = spawn("bun", [...cli, "--json", ...args], {
    cwd,
    env: { ...env, ...overrides },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "",
    stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const closed = once(child, "close").then(([code]) => code);
  const events = (): Event[] =>
    stdout
      .split("\n")
      .slice(0, -1)
      .map((line) => JSON.parse(line));
  return {
    child,
    events,
    closed,
    logs: () => stderr,
    async ready(count: number) {
      const ready = () => events().filter((e) => e.event === "ready");
      try {
        await expect.poll(() => ready().length, { timeout: 12_000 }).toBeGreaterThanOrEqual(count);
      } catch (error) {
        throw new Error(stdout + stderr, { cause: error });
      }
      return ready();
    },
    async [Symbol.asyncDispose]() {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      await closed;
    },
  };
}

test("workspace sessions reserve independent ports, report restarts and clean up hooks once", async () => {
  await using root = await fixture({
    "apps/shop/package.json": manifest("@demo/shop"),
    "apps/shop/src/server/index.ts": backend("one"),
    "apps/shop/stack.config.ts": hooks,
    "apps/admin/package.json": manifest("admin"),
    "apps/admin/src/server/index.ts": backend("admin"),
    "apps/admin/stack.config.ts": hooks,
    "apps/excluded/package.json": manifest("excluded"),
    "apps/excluded/src/server/worker.ts": "process.exit(41)",
    "packages/shared/package.json": manifest("shared"),
    "packages/other/package.json": '{"name":"other"}',
    "packages/other/src/index.html": "other",
  });
  const dir = join(root.cwd, "apps/shop");
  await using dev = launch(dir, ["--env", "custom"], { PORT: String(await freePort()) });
  const first = await dev.ready(2);
  const shop = first.find((e) => e.app === "@demo/shop")!;
  const admin = first.find((e) => e.app === "admin")!;
  expect(shop.origin).not.toBe(admin.origin);
  expect(shop.backend).toBe(shop.origin);
  const read = async (e: Event) => (await fetch(e.origin)).text();
  const stable = await read(admin);
  expect(stable).toMatch(/^admin:/);
  expect(await read(shop)).toMatch(/^one:/);
  expect(dev.logs()).toContain("[@demo/shop] [backend]");
  expect(dev.logs()).toContain("ordinary app output");
  await writeFile(join(dir, "src/server/index.ts"), backend("two"));
  const updated = (await dev.ready(3))[2];
  expect(updated).toMatchObject({ app: "@demo/shop", origin: shop.origin });
  expect(await read(updated)).toMatch(/^two:/);
  expect(await read(admin)).toBe(stable);
  dev.child.kill("SIGINT");
  expect(await dev.closed).toBe(130);
  for (const name of ["shop", "admin"]) {
    const app = name === "shop" ? "@demo/shop" : name;
    const records = dev.events().filter((e) => e.app === app);
    expect(records.map((e) => e.event)).toEqual(
      name === "shop"
        ? [
            "starting",
            "started",
            "ready",
            "restarting",
            "exited",
            "started",
            "ready",
            "stopping",
            "exited",
            "stopped",
          ]
        : ["starting", "started", "ready", "stopping", "exited", "stopped"],
    );
    expect(records.at(-1)?.code).toBe(130);
    expect(await readFile(join(root.cwd, "apps", name, "pre.log"), "utf8")).toBe("custom");
    expect(await readFile(join(root.cwd, "apps", name, "post.log"), "utf8")).toBe("clean\n");
  }
  await expect(read(shop)).rejects.toThrow();
  await expect(read(admin)).rejects.toThrow();
}, 30_000);

test("filters wait for worker setup and preserve a named Portless frontend and private backend", async () => {
  const port = await freePort();
  await using root = await fixture({
    "apps/web/package.json": manifest("web", "portless --name storefront stack dev"),
    "apps/web/src/index.html": "<html><body>storefront</body></html>",
    "apps/web/src/server/index.ts": backend("private"),
    "apps/web/node_modules/.bin/portless": `#!/bin/sh
test "$1" = "--name" || exit 3
export PORTLESS_URL="https://$2.localhost" HOST=127.0.0.1 PORT=${port}
shift 2
exec "$@"
`,
    "apps/jobs/package.json": manifest("jobs"),
    "apps/jobs/src/server/worker.ts":
      'while (!await Bun.file("allow-start").exists()) await Bun.sleep(25); setInterval(()=>{},1000);',
    "apps/skip/package.json": manifest("skip"),
    "apps/skip/src/server/index.ts": "process.exit(33)",
  });
  await chmod(join(root.cwd, "apps/web/node_modules/.bin/portless"), 0o755);
  await using dev = launch(root.cwd, ["--filter", "jobs,web", "--filter=web"]);
  expect((await dev.ready(1)).map((event) => event.app)).toEqual(["web"]);
  await writeFile(join(root.cwd, "apps/jobs/allow-start"), "");
  const ready = await dev.ready(2);
  expect(ready.find((e) => e.app === "jobs")).toMatchObject({ origin: null });
  const web = ready.find((e) => e.app === "web")!;
  expect(web.origin).toBe("https://storefront.localhost");
  expect(web.backend).not.toBe(`http://127.0.0.1:${port}`);
  expect(await (await fetch(web.backend!)).text()).toMatch(/^private:/);
  expect(await (await fetch(`http://127.0.0.1:${port}`)).text()).toContain("storefront");
  dev.child.kill("SIGTERM");
  expect(await dev.closed).toBe(143);
  expect(dev.events().filter((e) => e.event === "stopped")).toHaveLength(2);
}, 30_000);

test("invalid filters and conflicting Portless listeners start no sessions", async () => {
  await using root = await fixture({
    "apps/site/package.json": manifest("site", "portless site stack dev"),
    "apps/site/src/index.html": "site",
    "apps/dashboard/package.json": manifest("dashboard", "portless --name Site stack dev"),
    "apps/dashboard/src/index.html": "dashboard",
    "apps/api/package.json": manifest("api"),
    "apps/api/src/server/index.ts": backend("api"),
  });
  for (const [filter, error] of [
    ["site,missing", "Unknown workspace application: missing"],
    ["site,", "--filter requires"],
    ["site,dashboard", "Duplicate Portless name"],
    ["site,api", "One Portless listener"],
  ]) {
    const result = spawnSync("bun", [...cli, "--filter", filter, "--json"], {
      cwd: root.cwd,
      env: { ...env, PORTLESS_URL: "https://site.localhost", PORT: "3000" },
      encoding: "utf8",
      timeout: 5000,
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(error);
  }
}, 15_000);

test("a failed pre hook reports its status and waits for sibling shutdown", async () => {
  await using root = await fixture({
    "apps/bad/package.json": JSON.stringify({
      name: "bad",
      dependencies: { "@prinpo/stack": "catalog:" },
      scripts: {
        pre: "while [ ! -f ../jobs/up ]; do sleep 0.1; done; exit 23",
        post: "echo cleaned",
      },
    }),
    "apps/bad/stack.config.ts": hooks,
    "apps/bad/src/server/index.ts": backend("never"),
    "apps/jobs/package.json": manifest("jobs"),
    "apps/jobs/stack.config.ts": hooks,
    "apps/jobs/src/server/worker.ts": 'await Bun.write("up","yes"); setInterval(()=>{},1000)',
  });
  await using dev = launch(root.cwd);
  expect(await dev.closed).toBe(23);
  expect(dev.events().filter((e) => e.event === "stopped")).toMatchObject([
    { app: "bad", code: 23 },
    { app: "jobs", code: 143 },
  ]);
  expect(dev.logs()).toContain("[bad] cleaned");
  expect(await readFile(join(root.cwd, "apps/jobs/post.log"), "utf8")).toBe("clean\n");
}, 20_000);

test("frontend-only sessions report the actual Vite port when the preferred port is busy", async () => {
  await using root = await fixture({
    "apps/site/package.json": manifest("site"),
    "apps/site/src/index.html": "<html><body>site</body></html>",
    "apps/api/package.json": manifest("api"),
    "apps/api/src/server/index.ts": backend("api"),
  });
  const port = await freePort();
  await writeFile(
    join(root.cwd, "apps/site/vite.config.ts"),
    `export default {server:{port:${port}}}`,
  );
  await using blocker = createServer();
  blocker.listen(port, "localhost");
  await once(blocker, "listening");
  await using dev = launch(root.cwd, ["--filter=site"]);
  const [site] = await dev.ready(1);
  expect(site).toMatchObject({
    app: "site",
    origin: expect.stringMatching(/^http:\/\/localhost:/),
  });
  expect(new URL(site.origin).port).not.toBe(String(port));
  expect(await (await fetch(site.origin)).text()).toContain("site");
}, 25_000);

test("frontend readiness probes the Vite listener independently of the public origin", async () => {
  const port = await freePort();
  const origin = "https://[::1]:8443";
  await using root = await fixture({
    "apps/site/package.json": manifest("site"),
    "apps/site/src/index.html": "<html><body>site</body></html>",
    "apps/site/vite.config.ts": `export default {
      server: { host: "127.0.0.1", port: ${port}, strictPort: true, origin: "${origin}" }
    }`,
  });
  await using dev = launch(root.cwd);
  const [site] = await dev.ready(1);
  expect(site.origin).toBe(origin);
  expect(await (await fetch(`http://127.0.0.1:${port}`)).text()).toContain("site");
}, 25_000);

test("server environment changes publish the new listener and retire the old one", async () => {
  const port = await freePort();
  await using root = await fixture({
    "apps/api/package.json": manifest("api"),
    "apps/api/env/server/.env.development": `PORT=${port}\n`,
    "apps/api/src/server/index.ts":
      'if(process.env.INJECTED_VALUE) throw new Error("received another app environment");' +
      backend("api"),
  });
  await using dev = launch(root.cwd, [], {
    INJECTED_VALUE: "other-app",
    __VARLOCK_ENV: JSON.stringify({
      overrideKeys: [],
      config: { INJECTED_VALUE: { value: "other-app" } },
    }),
  });
  const [before] = await dev.ready(1);
  expect(before.origin).toBe(`http://127.0.0.1:${port}`);
  const replacement = await freePort();
  await writeFile(join(root.cwd, "apps/api/env/server/.env.development"), `PORT=${replacement}\n`);
  const [, after] = await dev.ready(2);
  expect(after.origin).toBe(`http://127.0.0.1:${replacement}`);
  expect(dev.events().find((e) => e.event === "restarting")).toMatchObject({
    path: "apps/api",
    changed: "env/server/.env.development",
  });
  await expect(fetch(before.origin)).rejects.toThrow();
  expect(await (await fetch(after.origin)).text()).toMatch(/^api:/);
}, 30_000);
