import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { expect, test } from "vite-plus/test";

import { createTestDirectory } from "./test-utils/directory";
import { freePort } from "./test-utils/port";

test("a built asset leaves no shutdown timer and admitted requests drain before disposal", async ({
  onTestFinished,
}) => {
  const cwd = await createTestDirectory("server-production");
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  const files = {
    "src/index.html": '<html><head><script type="module" src="/main.ts"></script></head></html>',
    "src/main.ts": 'console.log("' + "Stack ".repeat(1000) + '")',
    "src/public/assets/public-12345678.js": "public",
    "src/server/index.ts": `import { Elysia, startServer } from "@prinpo/stack/server";
      await startServer(async (resources) => {
        resources.defer(() => console.log("disposed"));
        const app = new Elysia().get("/api/drain", async () => {
          console.log("admitted");
          await new Promise(resolve => process.once("SIGTERM", resolve));
          await Bun.sleep(50);
          console.log("responded");
          return "complete";
        }).onStop(() => console.log("stopped"));
        return { app };
      }, {
        shutdownTimeoutMs: 3000,
        transformIndexHtml: html => html.replace("<head>", "<head><script>window.theme = 1</script>"),
        async onHtmlReady(document) {
          await Bun.write("prepared.json", JSON.stringify(document));
        }
      });`,
  };
  for (const [file, content] of Object.entries(files)) {
    await mkdir(dirname(join(cwd, file)), { recursive: true });
    await writeFile(join(cwd, file), content);
  }
  const env = {
    ...process.env,
    HOST: "127.0.0.1",
    PORT: String(await freePort()),
    NODE_ENV: "production",
    APP_ENV: "production",
    VARLOCK_TELEMETRY_DISABLED: "1",
  };
  const build = spawnSync("bun", ["--no-env-file", resolve("src/cli/main.ts"), "build"], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 20_000,
  });
  expect(build.status, build.stdout + build.stderr).toBe(0);
  const html = await readFile(join(cwd, "dist/client/index.html"), "utf8");
  const asset = html.match(/src="(\/assets\/[^"]+\.js)"/)![1];
  const child = spawn("bun", ["--no-env-file", "dist/server/index.js"], {
    cwd,
    env,
    timeout: 10_000,
    killSignal: "SIGKILL",
  });
  onTestFinished(() => {
    if (child.exitCode === null) child.kill("SIGKILL");
  });
  const closed = once(child, "close");
  let output = "";
  child.stdout.on("data", (data) => {
    output += data;
  });
  child.stderr.on("data", (data) => {
    output += data;
  });
  await expect.poll(() => output, { timeout: 5000 }).toContain("API listening");
  const origin = "http://127.0.0.1:" + env.PORT;
  const page = await fetch(origin);
  expect(page.headers.get("cache-control")).toBe("no-store");
  const document = await page.text();
  const scripts = [...document.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  expect(scripts).toHaveLength(2);
  expect(scripts[0][1]).toContain("__varlockPublicDynamicEnv");
  expect(JSON.parse(await readFile(join(cwd, "prepared.json"), "utf8"))).toEqual({
    html: document,
    inlineScriptHashes: scripts.map(
      ([, code]) => `'sha256-${createHash("sha256").update(code).digest("base64")}'`,
    ),
  });
  const original = await readFile(join(cwd, "dist/client", asset), "utf8");
  for (const encoding of ["br", "gzip"]) {
    const headers = { "Accept-Encoding": encoding };
    const script = await fetch(origin + asset, { headers });
    expect(script.headers.get("content-encoding")).toBe(encoding);
    expect(script.headers.get("content-type")).toContain("javascript");
    expect(script.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(script.headers.get("vary")).toBe("Accept-Encoding");
    expect(await script.text()).toBe(original);
    const head = await fetch(origin + asset, { method: "HEAD", headers });
    expect(head.headers.get("content-length")).toEqual(script.headers.get("content-length"));
    const conditional = await fetch(origin + asset, {
      headers: { ...headers, "If-None-Match": script.headers.get("etag")! },
    });
    expect(conditional.status).toBe(304);
    for (const key of ["etag", "cache-control", "vary", "last-modified"])
      expect(conditional.headers.get(key)).toBe(script.headers.get(key));
  }
  const range = await fetch(origin + asset, { headers: { Range: "bytes=3-9" } });
  expect(range.status).toBe(206);
  expect(range.headers.get("content-range")).toBe(`bytes 3-9/${Buffer.byteLength(original)}`);
  expect(await range.text()).toBe(original.slice(3, 10));
  const mutable = await fetch(origin + "/assets/public-12345678.js");
  expect(mutable.headers.get("cache-control")).toBe("no-cache");
  expect(await mutable.text()).toBe("public");
  expect((await fetch(origin + "/.vite/stack.json")).status).toBe(404);
  const active = fetch(origin + "/api/drain");
  await expect.poll(() => output, { interval: 10 }).toContain("admitted");
  const started = performance.now();
  child.kill("SIGTERM");
  expect(await (await active).text()).toBe("complete");
  const [status] = await closed;
  expect(status, output).toBe(143);
  expect(output).not.toContain("shutdown timed out");
  expect(performance.now() - started).toBeLessThan(2000);
  expect(output).toMatch(/admitted[\s\S]*Stopping\.\.\.[\s\S]*responded\nstopped\ndisposed/);
}, 30_000);
