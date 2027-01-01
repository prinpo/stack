import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vite-plus/test";

import { staticExample } from "../../../scripts/release/static";
import { devDependencies, version } from "../package.json";
import { injectClientEnv } from "../src/env/html";
import { serveAppPlugin } from "../src/serve-app";
import { Elysia } from "../src/server";
import { stackCli as cli, createTestDirectory, stackRoot } from "./test-utils/directory";
import { freePort } from "./test-utils/port";

const directories: string[] = [];
const path = "/docs/upgrades/0.2.0";
const env = {
  ...process.env,
  NO_COLOR: "1",
  VARLOCK_TELEMETRY_DISABLED: "1",
  PRIVATE_BUILD_SENTINEL: "should-never-appear",
};
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { force: true, recursive: true });
});

async function fixture() {
  const cwd = await createTestDirectory("static-site");
  directories.push(cwd);
  await staticExample(cwd, stackRoot);
  const write = async (name: string, body: string) => {
    const file = join(cwd, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, body);
  };
  await write(
    "package.json",
    JSON.stringify({
      type: "module",
      dependencies: {
        "@prinpo/stack": version,
        react: devDependencies.react,
        "react-dom": devDependencies["react-dom"],
      },
    }),
  );
  await write(
    "vite.config.ts",
    'import {stack} from "@prinpo/stack/vite";export default {plugins:stack()}',
  );
  await write(
    "env/client/.env.schema",
    "# @redact=false @preventLeaks=false\n# ---\n# @public @dynamic\nRUNTIME_LABEL=default\n# @public @static\nPUBLIC_LABEL=Guide\n",
  );
  await write(
    "env/server/.env.schema",
    "# @redact=false @preventLeaks=false\n# ---\n# @sensitive @required @dynamic\nREQUIRED_SECRET=\n",
  );
  return { cwd, write, read: (file: string) => readFile(join(cwd, file), "utf8") };
}

function run(cwd: string, args: string[], success = true) {
  const result = spawnSync("bun", ["--no-env-file", cli, ...args], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 30000,
  });
  expect(result.status, result.stdout + result.stderr).toBe(success ? 0 : 1);
  return success ? result.stdout : result.stderr + result.stdout;
}

async function serve(
  cwd: string,
  mode: "start" | "preview",
  check: (origin: string) => Promise<void>,
) {
  const port = String(await freePort());
  const origin = "http://127.0.0.1:" + port;
  const entry = existsSync(join(cwd, ".stack-inventory.json")) ? "node_modules/.bin/stack" : cli;
  const child = spawn("bun", ["--no-env-file", entry, mode], {
    cwd,
    env: { ...env, HOST: "127.0.0.1", PORT: port, RUNTIME_LABEL: mode },
    timeout: 30000,
  });
  const stopped = once(child, "close");
  let output = "";
  for (const stream of [child.stderr, child.stdout])
    stream.on("data", (chunk) => (output += chunk));
  try {
    await expect.poll(() => output, { timeout: 10000 }).toContain("App listening");
    await check(origin);
  } finally {
    child.kill("SIGTERM");
    await stopped;
  }
}

async function extendedSite() {
  const app = await fixture();
  await app.write(
    "src/routes/old.tsx",
    `import {createFileRoute,redirect} from "@prinpo/stack/react";export const Route=createFileRoute("/old")({beforeLoad(){throw redirect({to:"/",statusCode:301})}})`,
  );
  await app.write(
    "src/routes/private.tsx",
    `import {createFileRoute} from "@prinpo/stack/react";export const Route=createFileRoute("/private")({loader(){throw Error("excluded")}})`,
  );
  await app.write(
    "src/routes/docs.$.tsx",
    `
    import {createFileRoute,Link} from "@prinpo/stack/react";
    import {pageHead} from "@prinpo/stack/static";
    import {ENV} from "@prinpo/stack/env";
    import {useEffect,useId} from "react";
    import "./guide.css";
    export const Route=createFileRoute("/docs/$")({
      loader:async({params})=>({
        title:ENV.PUBLIC_LABEL+" "+params._splat,
        source:typeof window==="undefined"?(process.env.PRIVATE_BUILD_SENTINEL??"server"):"browser",
        text:"</script><script>window.injected=true</script>"
      }),
      head:({loaderData})=>pageHead({title:loaderData.title,description:"Documentation",image:"https://docs.example.org/card.png"}),
      component:Guide
    });
    function Guide(){
      const data=Route.useLoaderData();
      const id=useId();
      useEffect(()=>{document.body.dataset.ready=ENV.RUNTIME_LABEL;document.body.dataset.id=id},[id]);
      return <main id={id}><h1>{data.title}</h1><p>{data.source}</p><Link to="/">Home</Link></main>
    }`,
  );
  await app.write("src/routes/guide.css", "h1{color:rebeccapurple}");
  await app.write(
    "src/prerender.ts",
    `export default {
    paths:["upgrades/0.2.0","en","pl"].map(_splat=>({to:"/docs/$",params:{_splat}})),
    spa:["/app"],exclude:["/private"],
    alternates:[{en:"/docs/en",pl:"/docs/pl","x-default":"/docs/en"}]
  }`,
  );
  return app;
}

test("generate deterministic HTML and sitemap, preserve split routes, prepare CSP and protect aliases", async () => {
  const { cwd, read, write } = await extendedSite();
  const report = JSON.parse(run(cwd, ["build", "--json"]));
  expect(report.prerender).toEqual({
    pages: ["/", "/docs/en", "/docs/pl", path],
    spa: ["/app"],
    redirects: { "/old": { status: 301, location: "/" } },
  });
  const assets = join(cwd, "dist/client");
  const file = "dist/client" + path + "/index.html";
  const html = await read(file);
  expect(html).toContain("<title>Guide upgrades/0.2.0</title>");
  expect(html).toContain('<link rel="canonical" href="https://docs.example.org' + path + '">');
  expect(html).toContain('property="og:image" content="https://docs.example.org/card.png"');
  expect(html).toContain("<h1>Guide upgrades/0.2.0</h1><p>server</p>");
  expect(html).toContain('rel="stylesheet"');
  expect(html).not.toMatch(/<script>window.injected|should-never-appear|__varlockPublicDynamicEnv/);
  const xml = await read("dist/client/sitemap.xml");
  expect(xml.match(/<loc>/g)).toHaveLength(4);
  expect(xml.match(/hreflang="x-default"/g)).toHaveLength(2);
  expect(xml).not.toMatch(/private|\/old|\/app/);
  const manifest = await read("dist/client/.vite/stack-pages.json");
  const chunks = await readdir(join(assets, "assets"));
  expect(chunks.filter((name) => name.endsWith(".js")).length).toBeGreaterThan(2);
  for (const name of chunks.filter((name) => name.endsWith(".js")))
    expect(await read("dist/client/assets/" + name)).not.toContain("x-default");
  run(cwd, ["build"]);
  expect(await read(file)).toEqual(html);
  expect(await read("dist/client/.vite/stack-pages.json")).toEqual(manifest);
  expect(await read("dist/client/sitemap.xml")).toEqual(xml);
  expect(
    (await readdir(join(cwd, ".tanstack"))).some((name) => name.startsWith("prerender-")),
  ).toBe(false);

  const prepared = new Map<string | undefined, readonly string[]>();
  await write(file + ".br", "stale");
  const api = new Elysia()
    .get("/api/health", () => "ok")
    .use(
      await serveAppPlugin({
        assets,
        transformIndexHtml: (html) =>
          injectClientEnv(html, { RUNTIME_LABEL: "ready" }, ["RUNTIME_LABEL"]),
        onHtmlReady: ({ path, inlineScriptHashes }) => {
          prepared.set(path, inlineScriptHashes);
        },
      }),
    );
  function request(url: string, method = "GET") {
    return api.handle(
      new Request("http://localhost" + url, {
        method,
        headers: { accept: "text/html", "accept-encoding": "br" },
      }),
    );
  }
  expect(prepared.size).toBe(5);
  expect(prepared.get(path)).toHaveLength(2);
  expect(prepared.get(path)).not.toEqual(prepared.get("/"));
  expect(await (await request("/api/health")).text()).toBe("ok");
  for (const alias of [path + "/", path + "/index.html", path.replace("docs", "%64ocs")]) {
    const response = await request(alias + "?ref=test");
    expect(response.status, alias).toBe(308);
    expect(response.headers.get("location")).toBe(path + "?ref=test");
  }
  expect((await request("/index.html")).headers.get("location")).toBe("/");
  expect((await request("/old")).status).toBe(301);
  const response = await request(path);
  const final = await response.text();
  expect(final).toContain("ready");
  expect(response.headers.get("content-encoding")).toBeNull();
  const head = await request(path, "HEAD");
  expect(head.headers.get("content-length")).toBe(String(Buffer.byteLength(final)));
  expect(await head.text()).toBe("");
  for (const missing of [
    "/missing",
    "/private",
    "/api/missing",
    "/app/missing.js",
    "/apple",
    "/.vite/stack-pages.json",
    path + "/index.html.br",
    "/docs%2fen",
    "//docs/en",
  ])
    expect((await request(missing)).status, missing).toBe(404);
  expect((await request(path, "POST")).status).toBe(404);
  const fallback = await (await request("/app/dashboard")).text();
  expect(fallback).toContain("ready");
  expect(fallback).not.toContain("data-stack-page");
  await rm(join(assets, ".vite/stack-pages.json"));
  await expect(serveAppPlugin({ assets })).rejects.toThrow("Missing static page manifest");
  await write("src/prerender.ts", 'export default {exclude:["/private"]}');
  run(cwd, ["build"]);
  expect(existsSync(join(cwd, file))).toBe(false);
  expect(await read("dist/client/sitemap.xml")).not.toContain(path);
}, 30000);

test("preview, start and relocated standalone share clean URLs and startup configuration", async () => {
  const { cwd, write } = await extendedSite();
  run(cwd, ["build", "--standalone"]);
  run(cwd, ["verify", "--standalone", "--smoke", "--path", path]);
  for (const mode of ["preview", "start", "standalone"] as const) {
    const command = mode === "preview" ? "preview" : "start";
    await serve(
      mode === "standalone" ? join(cwd, "dist/standalone") : cwd,
      command,
      async (origin) => {
        const response = await fetch(origin + path + "?utm=one");
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.text()).toContain(command);
        expect(
          (await fetch(origin + "/missing", { headers: { accept: "text/html" } })).status,
        ).toBe(404);
        expect((await fetch(origin + path + "/", { redirect: "manual" })).status).toBe(308);
        const pages = await Promise.all(
          ["en", "pl"].map(async (locale) => (await fetch(origin + "/docs/" + locale)).text()),
        );
        expect(pages[0]).toContain("<title>Guide en</title>");
        expect(pages[1]).toContain("<title>Guide pl</title>");
      },
    );
  }
  await write("dist/standalone/dist/client/docs/en/index.html", "bad");
  expect(run(cwd, ["verify", "--standalone"], false)).toContain("Modified static file");
}, 60000);

const chromiumPath = process.env.CHROMIUM_PATH ?? "/usr/bin/chromium";
test.skipIf(!existsSync(chromiumPath))(
  "hydrate server loader data once and update metadata on browser navigation",
  async () => {
    const { cwd } = await extendedSite();
    run(cwd, ["build"]);
    await serve(cwd, "start", async (origin) => {
      const browser = spawnSync(
        "bun",
        [
          "--no-env-file",
          join(stackRoot, "tests/fixtures/static-browser.mjs"),
          chromiumPath,
          origin + path,
        ],
        { encoding: "utf8", timeout: 20000 },
      );
      expect(browser.status, browser.stdout + browser.stderr).toBe(0);
    });
  },
  35000,
);

test("fail closed for runtime inputs, import violations, aliases, collisions and non-200 routes", async () => {
  const { cwd, write } = await fixture();
  const invalid = (message: string) => {
    expect(run(cwd, ["build"], false)).toContain(message);
    expect(existsSync(join(cwd, "dist/manifest.json"))).toBe(false);
    expect(existsSync(join(cwd, "dist/client/.vite/stack-pages.json"))).toBe(false);
  };
  const page = (code: string) =>
    `import {createFileRoute,redirect,notFound} from "@prinpo/stack/react";import {ENV} from "@prinpo/stack/env";export const Route=createFileRoute("/test")({${code},head:()=>({meta:[{title:"Test"},{name:"description",content:"Test"}]})})`;
  await write("src/routes/test.tsx", page("component:()=> <h1>{ENV.RUNTIME_LABEL}</h1>"));
  invalid("Cannot prerender /test");
  await write("src/routes/test.tsx", page("loader:()=>{throw notFound()}"));
  invalid("Router returned HTTP 404");
  await write(
    "src/routes/test.tsx",
    page('beforeLoad:()=>{throw redirect({href:"https://evil.example/"})}'),
  );
  invalid("Unsafe static page path");
  await write(
    "src/routes/test.tsx",
    page(
      'validateSearch:search=>search,beforeLoad:({search})=>{throw redirect({href:search.guide?"/docs/upgrades/0.2.0":"/"})}',
    ),
  );
  invalid("cannot depend on search");
  await write("src/routes/test.tsx", page("ssr:false,component:()=> <h1>Client only</h1>"));
  invalid("Cannot prerender /test");
  await write(
    "src/routes/test.tsx",
    page("loaderDeps:({search})=>search,component:()=> <h1>Query</h1>"),
  );
  invalid("cannot depend on search");
  await write("src/routes/test.tsx", page("component:()=> <h1>test</h1>"));
  await write("src/public/test/index.html.gz", "stale");
  invalid("collides");
  await write(
    "src/prerender.ts",
    'import {data} from "./private.server";export default {paths:data}',
  );
  await write("src/private.server.ts", "export const data=[]");
  invalid("Server-only import");
  await rm(join(cwd, "src/site.ts"));
  expect(run(cwd, ["doctor", "--json"], false)).toContain("prerender requires");
}, 45000);
