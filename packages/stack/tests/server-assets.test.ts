import { createHash } from "node:crypto";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { afterEach, expect, test, vi } from "vite-plus/test";

import { compressClient } from "../src/cli/compress-client";
import { serveAppPlugin } from "../src/serve-app";
import { Elysia } from "../src/server";
import { createTestDirectory } from "./test-utils/directory";

const directories: string[] = [];
afterEach(async () => {
  for (const root of directories.splice(0)) await rm(root, { recursive: true, force: true });
});

const text = "0123456789".repeat(300);
async function fixture() {
  const root = await createTestDirectory("static");
  directories.push(root);
  const assets = join(root, "client");
  await mkdir(assets);
  await writeFile(join(assets, "index.html"), "<head></head>");
  await writeFile(join(assets, "content.txt"), text);
  return { root, assets };
}

async function handler(assets: string) {
  const app = new Elysia().use(await serveAppPlugin({ assets }));
  return (path: string, headers: Record<string, string> = {}, method = "GET") =>
    app.handle(new Request("http://localhost" + path, { headers, method }));
}

test("compression honors quality, wildcards, identity exclusions and variant validators", async () => {
  const { assets } = await fixture();
  await compressClient(assets);
  const request = await handler(assets);
  const get = (encoding: string, headers: Record<string, string> = {}) =>
    request("/content.txt", { "Accept-Encoding": encoding, ...headers });
  const brotli = await get("gzip, br");
  expect(brotli.headers.get("content-encoding")).toBe("br");
  expect(brotliDecompressSync(await brotli.bytes()).toString()).toBe(text);
  const gzip = await get("br;q=0.2, Gzip; q=0.9");
  expect(gzip.headers.get("content-encoding")).toBe("gzip");
  expect(gunzipSync(await gzip.bytes()).toString()).toBe(text);
  expect((await get("*;q=1, br;q=0")).headers.get("content-encoding")).toBe("gzip");
  expect((await get("*;q=0")).status).toBe(406);
  const identity = await get("gzip;q=0, br;q=0");
  expect(identity.headers.get("content-encoding")).toBeNull();
  expect(identity.headers.get("vary")).toBe("Accept-Encoding");
  expect(await identity.text()).toBe(text);
  const etag = brotli.headers.get("etag")!;
  expect(etag).not.toBe(gzip.headers.get("etag"));
  expect((await get("gzip", { "If-None-Match": etag })).status).toBe(200);
  expect((await get("br", { "If-None-Match": `"other", ${etag}` })).status).toBe(304);
  expect((await request("/content.txt.gz")).status).toBe(404);
  expect((await request("/content.txt.br")).status).toBe(404);
});

test("mutable public files revalidate and serve single byte ranges with correct metadata", async () => {
  const { assets } = await fixture();
  const request = await handler(assets);
  const head = await request("/content.txt", {}, "HEAD");
  expect(head.headers.get("cache-control")).toBe("no-cache");
  expect(head.headers.get("content-length")).toBe(String(text.length));
  expect(await head.text()).toBe("");
  const date = head.headers.get("last-modified")!;
  const fresh = await request("/content.txt", { "If-Modified-Since": date });
  expect(fresh.status).toBe(304);
  expect(fresh.headers.get("cache-control")).toBe("no-cache");
  expect(fresh.headers.get("etag")).toBe(head.headers.get("etag"));
  const stale = await request("/content.txt", {
    "If-Modified-Since": date,
    "If-None-Match": '"other"',
  });
  expect(stale.status).toBe(200);
  for (const range of ["bytes=-4", "bytes=2996-", "bytes=2996-4000"]) {
    const response = await request("/content.txt", { Range: range, "If-Range": date });
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 2996-2999/3000");
    expect(response.headers.get("content-length")).toBe("4");
    expect(await response.text()).toBe("6789");
  }
  expect((await request("/content.txt", { Range: "bytes=0-9", "If-Range": '"old"' })).status).toBe(
    200,
  );
  const outside = await request("/content.txt", { Range: "bytes=3000-" });
  expect(outside.status).toBe(416);
  expect(outside.headers.get("content-range")).toBe("bytes */3000");
});

test("only regular public assets are served and compressed, including encoded filenames", async () => {
  const { assets, root } = await fixture();
  await mkdir(join(assets, ".vite"));
  await mkdir(join(assets, "api"));
  await mkdir(join(assets, "docs"));
  await writeFile(join(assets, "docs/index.html"), "documentation");
  await writeFile(join(assets, "api/file.txt"), text);
  await writeFile(join(assets, ".env.local"), text);
  await writeFile(join(assets, "index.html.gz"), "unprepared");
  await writeFile(join(assets, ".vite/stack.json"), JSON.stringify({ file: { file: text } }));
  await writeFile(join(assets, "sp ace.txt"), "encoded");
  await writeFile(join(root, "private.txt"), text);
  await symlink(join(root, "private.txt"), join(assets, "outside.txt"));
  await symlink(root, join(assets, "link"));
  await symlink(join(assets, "index.html"), join(assets, "other.html"));
  await compressClient(assets);
  for (const name of ["outside.txt", "link/private.txt", ".vite/stack.json", "index.html"])
    await expect(readFile(join(assets, name + ".br"))).rejects.toMatchObject({ code: "ENOENT" });
  const request = await handler(assets);
  for (const path of [
    "/index.html.gz",
    "/outside.txt",
    "/link/private.txt",
    "/other.html",
    "/%2eenv.local",
    "/.vite/stack.json",
    "/%61pi/file.txt",
    "/api%2ffile.txt",
    "/..%2fprivate.txt",
    "/..%5cprivate.txt",
    "/content.txt%00",
  ]) {
    const response = await request(path, { Accept: "text/html" });
    expect(response.status, path).toBe(404);
  }
  expect((await request("/%zz")).status).toBe(400);
  expect(await (await request("/sp%20ace.txt?cache=no")).text()).toBe("encoded");
  expect(await (await request("/docs")).text()).toBe("documentation");
  expect((await request("/content.txt", {}, "POST")).status).toBe(404);
  await rm(join(assets, "sp ace.txt"));
  expect((await request("/sp%20ace.txt")).status).toBe(404);
  await symlink(join(root, "private.txt"), join(assets, "sp ace.txt"));
  expect((await request("/sp%20ace.txt")).status).toBe(404);
});

test("the HTML hook hashes final inline script text with browser line endings once", async () => {
  const { assets } = await fixture();
  const onHtmlReady = vi.fn();
  const html =
    '<head><script src="/other.js">ignored</script><script type="module">\r\nalert("&amp;")</script></head>';
  const app = new Elysia().use(
    await serveAppPlugin({ assets, transformIndexHtml: () => html, onHtmlReady }),
  );
  for (const path of ["/", "/index.html", "/projects"])
    expect(
      await (
        await app.handle(
          new Request("http://localhost" + path, { headers: { Accept: "text/html" } }),
        )
      ).text(),
    ).toBe(html);
  const digest = createHash("sha256").update('\nalert("&amp;")').digest("base64");
  expect(onHtmlReady).toHaveBeenCalledExactlyOnceWith({
    html,
    inlineScriptHashes: [`'sha256-${digest}'`],
  });
});
