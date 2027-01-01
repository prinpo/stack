import { spawnSync } from "node:child_process";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { join } from "node:path";
import { createServer } from "vite";
import { afterEach, expect, test, vi } from "vite-plus/test";

import { portlessOrigin, sessionListeners } from "../src/cli/listeners";
import { varlockVitePlugin } from "../src/env/vite";
import { stack } from "../src/vite";
import { createTestDirectory, stackRoot } from "./test-utils/directory";
import { freePort } from "./test-utils/port";
import { closeViteServer } from "./test-utils/vite-server";

const cleanup: Array<() => Promise<unknown>> = [];

test("Vite's default config loader tracks the linked preset and helpers under Bun", () => {
  const result = spawnSync(
    "bun",
    [
      "--no-env-file",
      "--eval",
      `import { loadConfigFromFile } from "vite";
const loaded = await loadConfigFromFile(
  { command: "serve", mode: "development" },
  "vite.config.ts", undefined, "silent",
);
if (!loaded) throw new Error("Example config was not loaded");
console.log(JSON.stringify(loaded.dependencies));`,
    ],
    { cwd: join(process.cwd(), "examples/fullstack"), encoding: "utf8", timeout: 15_000 },
  );
  expect(result.status, result.stderr).toBe(0);
  const dependencies = JSON.parse(result.stdout) as string[];
  expect(dependencies).toContain(join(stackRoot, "src/vite.ts"));
  expect(dependencies).toContain(join(stackRoot, "src/env/server.ts"));
});

afterEach(async () => {
  for (const close of cleanup.reverse()) await close();
  cleanup.length = 0;
});

async function application() {
  const root = await createTestDirectory();
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "src/routes"), { recursive: true });
  await writeFile(
    join(root, "src/routes/__root.tsx"),
    'import { createRootRoute } from "@prinpo/stack/react";\nexport const Route = createRootRoute();\n',
  );
  return root;
}

test("the Vite preset serves src/index.html at the public origin without moving project configuration", async () => {
  const root = await application();
  await writeFile(
    join(root, "src/index.html"),
    "<html><head></head><body>Source HTML entry</body></html>",
  );
  const server = await createServer({
    configFile: false,
    root,
    plugins: [stack()],
    server: { host: "127.0.0.1", port: 0 },
  });
  cleanup.push(() => closeViteServer(server));
  await server.listen();
  const origin = server.resolvedUrls?.local[0];
  if (!origin) throw new Error("Missing browser origin");
  expect(await (await fetch(origin)).text()).toContain("Source HTML entry");
  expect(server.config.root).toBe(join(root, "src"));
});

test("custom client schemas generate env modules under the explicit Vite project root", async () => {
  const root = await application();
  await mkdir(join(root, "config/client"), { recursive: true });
  await writeFile(
    join(root, "config/client/.env.schema"),
    "# @redact=false @preventLeaks=false\n# @generateTsTypes(path=../../src/env-gen/client.ts, exposeEnv=local, icons=false)\n# ---\n# @public\nLAYOUT_NAME=example\n",
  );
  const server = await createServer({
    configFile: false,
    root,
    plugins: [varlockVitePlugin({ client: "config/client" })],
  });
  cleanup.push(() => closeViteServer(server));
  expect(await readFile(join(root, "src/env-gen/client.ts"), "utf8")).toContain("LAYOUT_NAME");
});

test.each([
  { prefix: undefined, path: "/api/health?source=example" },
  { prefix: "/rpc/", path: "/rpc/health?source=example" },
])("the Vite preset proxies $path without rewriting it", async ({ prefix, path }) => {
  const backend = createHttpServer((request, response) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ path: request.url }));
  });
  await new Promise<void>((resolve) => backend.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => new Promise<void>((resolve) => backend.close(() => resolve())));
  const address = backend.address();
  if (!address || typeof address === "string") throw new Error("Missing backend address");

  const server = await createServer({
    configFile: false,
    root: await application(),
    plugins: [
      stack({
        api: {
          target: `http://127.0.0.1:${address.port}`,
          prefix,
          routes: ["/login", "/internal/*"],
        },
      }),
    ],
    server: { host: "127.0.0.1", port: 0 },
  });
  cleanup.push(() => closeViteServer(server));
  await server.listen();
  const origin = server.resolvedUrls?.local[0];
  if (!origin) throw new Error("Missing browser origin");

  for (const url of [path, "/login?next=%2Fcart", "/internal/health"]) {
    const response = await fetch(new URL(url, origin));
    expect(await response.json()).toEqual({ path: url });
  }
  const unrelated = await fetch(new URL(`${prefix?.replace(/\/+$/, "") ?? "/api"}ary`, origin));
  expect(unrelated.status).toBe(404);
});

test.each([
  "",
  "/",
  "/*",
  "login",
  "//host/login",
  "/login?x",
  "/login#x",
  "/a/../b",
  "/a/*/b",
  "/a**",
])("invalid additional proxy path %j fails during configuration", (route) => {
  expect(() => stack({ api: { routes: [route] } })).toThrow("api.routes");
});

// Concurrent subprocess launches can briefly keep the old socket open after stop(true).
async function rebindBackend<T>(start: () => T, retries = 40) {
  for (let attempt = 0; ; attempt++) {
    try {
      return start();
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EADDRINUSE")) throw error;
      if (attempt >= retries) throw error;
      await Bun.sleep(25);
    }
  }
}

test("backend rebind succeeds after a transient port conflict", async () => {
  const start = vi
    .fn(() => "listening")
    .mockImplementationOnce(() => {
      throw Object.assign(new Error("busy"), { code: "EADDRINUSE" });
    });
  await expect(rebindBackend(start)).resolves.toBe("listening");
  expect(start).toHaveBeenCalledTimes(2);
});

test.each([
  ["EACCES", 1],
  ["EADDRINUSE", 2],
] as const)(
  "backend rebind propagates the last %s error after %i attempts",
  async (code, attempts) => {
    const errors: Error[] = [];
    const start = () => {
      const error = Object.assign(new Error(code), { code });
      errors.push(error);
      throw error;
    };
    const failure = await rebindBackend(start, 1).catch((error: unknown) => error);
    expect(errors).toHaveLength(attempts);
    expect(failure).toBe(errors.at(-1));
  },
);

test("additional routes follow each Portless session's private backend across restarts", async () => {
  using ports = new DisposableStack();
  async function session(name: string) {
    const root = await application();
    await writeFile(join(root, "src/index.html"), `<html><body>${name} SPA</body></html>`);
    const env = {
      PORTLESS_URL: `https://${name}.localhost`,
      HOST: "127.0.0.1",
      PORT: String(await freePort()),
    };
    const origin = portlessOrigin(env)!;
    const { overrides } = await sessionListeners(
      ports,
      { frontend: true, backend: true, worker: false },
      env,
      true,
      origin,
    );
    function start(revision: number) {
      return Bun.serve({
        hostname: overrides.HOST,
        port: Number(overrides.PORT),
        fetch(request) {
          const { pathname, search } = new URL(request.url);
          return Response.json({ name, revision, path: pathname + search });
        },
      });
    }
    let backend = start(1);
    cleanup.push(() => backend.stop(true));
    vi.stubEnv("PORTLESS_URL", origin.url);
    vi.stubEnv("PORT", overrides.PORT);
    vi.stubEnv("HOST", overrides.HOST);
    try {
      const server = await createServer({
        configFile: false,
        root,
        plugins: [stack({ api: { routes: ["/login", "/auth.v1", "/internal/*"] } })],
        server: { host: origin.host, port: Number(origin.port), strictPort: true },
      });
      cleanup.push(() => closeViteServer(server));
      await server.listen();
    } finally {
      vi.unstubAllEnvs();
    }
    return {
      get: (path: string) => fetch(`http://${origin.host}:${origin.port}${path}`),
      async restart() {
        await backend.stop(true);
        backend = await rebindBackend(() => start(2));
      },
    };
  }
  const shop = await session("shop");
  const admin = await session("admin");
  for (const path of [
    "/api?a=1",
    "/login",
    "/login?next=%2Fcart&x=3",
    "/auth.v1",
    "/internal",
    "/internal/a/b?c=1",
  ]) {
    expect(await (await shop.get(path)).json()).toEqual({ name: "shop", revision: 1, path });
  }
  for (const path of [
    "/logins",
    "/login/next",
    "/login/",
    "/authXv1",
    "/internals?x=1",
    "/?next=/login",
  ]) {
    expect(await (await shop.get(path)).text()).toContain("shop SPA");
  }
  await shop.restart();
  expect(await (await shop.get("/internal/check")).json()).toMatchObject({
    name: "shop",
    revision: 2,
  });
  expect(await (await admin.get("/login")).json()).toMatchObject({ name: "admin", revision: 1 });
});

test("file route generation preserves imports through Stack", async () => {
  const root = await application();
  const routeFile = join(root, "src/routes/index.tsx");
  await writeFile(
    routeFile,
    'import { createFileRoute } from "@prinpo/stack/react";\nexport const Route = createFileRoute("/")({ component: () => <h1>Hello</h1> });\n',
  );
  const server = await createServer({ configFile: false, root, plugins: [stack()] });
  cleanup.push(() => closeViteServer(server));

  expect(await readFile(routeFile, "utf8")).not.toContain("@tanstack/react-router");
  expect(await readFile(join(root, "src/routeTree.gen.ts"), "utf8")).toContain("IndexRouteImport");
  expect(server.config.server.proxy).toBeUndefined();
});

test("new file routes are generated at configurable locations during development", async () => {
  const root = await application();
  await rename(join(root, "src/routes"), join(root, "pages"));
  const server = await createServer({
    configFile: false,
    root,
    plugins: [stack({ router: { routesDirectory: "pages", generatedRouteTree: "route-tree.ts" } })],
    server: { host: "127.0.0.1", port: 0 },
  });
  cleanup.push(() => closeViteServer(server));
  await server.listen();
  const route = join(root, "pages/notes.tsx");
  await expect.poll(() => server.watcher.getWatched()[join(root, "pages")]).toContain("__root.tsx");
  await writeFile(
    route,
    'import { createFileRoute } from "@prinpo/stack/react";\nexport const Route = createFileRoute("/wrong")({ component: () => <h1>Notes</h1> });\n',
  );
  await expect
    .poll(() => readFile(join(root, "route-tree.ts"), "utf8"))
    .toContain("NotesRouteImport");
  expect(await readFile(route, "utf8")).toContain('createFileRoute("/notes")');
  expect(await readFile(route, "utf8")).not.toContain("@tanstack/react-router");
  await rm(route);
  await expect
    .poll(() => readFile(join(root, "route-tree.ts"), "utf8"))
    .not.toContain("NotesRouteImport");
});

test("Node can load the same Stack preset and tooling for Vite+ task planning", () => {
  const result = spawnSync(
    "node",
    [
      "--input-type=module",
      "-e",
      `
    import {stack,stackImports,stackTooling} from "@prinpo/stack/vite";
    const preset = stack({api:{routes:["/login"]},importProtection:{serverOnly:["src/engine/**"]}});
    if(!preset.length || !stackTooling().fmt.ignorePatterns.length) throw Error("missing preset");
    for (const path of ["api", "cookies", "social-providers"]) {
      if (!stackImports().paths.some(rule => rule.name === "better-auth/" + path && rule.message.includes("@prinpo/stack/auth/" + path))) throw Error("missing auth import rule");
    }
  `,
    ],
    { encoding: "utf8" },
  );
  expect(result.status, result.stderr).toBe(0);
});
