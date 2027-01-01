import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { build, createServer } from "vite";
import { afterEach, expect, test } from "vite-plus/test";

import { stack } from "../src/vite";
import { createTestDirectory, stackRoot } from "./test-utils/directory";
import { closeViteServer } from "./test-utils/vite-server";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.reverse()) await close();
  cleanup.length = 0;
});

interface Options {
  serverEnv?: string;
  serverOnly?: readonly string[];
  workspaceApp?: boolean;
  preserveSymlinks?: boolean;
  include?: string[];
}

async function application(files: Record<string, string>, options: Options = {}) {
  const directory = await createTestDirectory("imports");
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const root = options.workspaceApp ? join(directory, "apps/reports") : directory;
  async function write(path: string, source: string) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), source);
  }
  for (const [path, source] of Object.entries({
    "src/index.html": '<script type="module" src="/main.ts"></script>',
    "src/routes/__root.tsx":
      'import {createRootRoute} from "@prinpo/stack/react"; export const Route = createRootRoute();',
    "src/server/private.ts":
      'export const token = "SERVER_PRIVATE"; export type App = typeof token;',
    ...files,
  }))
    await write(path, source);
  const config = () => ({
    configFile: false as const,
    root,
    plugins: [
      stack({
        api: options.serverEnv
          ? { serverEnv: options.serverEnv, target: "http://127.0.0.1:3000" }
          : undefined,
        importProtection: { serverOnly: options.serverOnly },
      }),
    ],
    optimizeDeps: { include: options.include },
    logLevel: "silent" as const,
    resolve: {
      preserveSymlinks: options.preserveSymlinks,
      alias: { "@": join(root, "src"), db: resolve(stackRoot, "src/database.ts") },
    },
  });
  return {
    root,
    write,
    build: () => build({ ...config(), build: { write: false } }),
    async dev() {
      const server = await createServer({
        ...config(),
        server: { preTransformRequests: false, host: "127.0.0.1", port: 0 },
      });
      cleanup.push(() => closeViteServer(server));
      await server.listen();
      return server;
    },
  };
}

test("browser builds allow erased contracts, shared schemas and a custom public ENV accessor", async () => {
  const app = await application({
    "env/server/.env.schema": "# @generateTsTypes(path=../../outside.ts)\n# ---\nSECRET=ignored\n",
    "env/client/.env.schema":
      "# @generateTsTypes(path=../../src/env-gen/nested/public.ts, exposeEnv=local, icons=false)\n# ---\n# @public\nTITLE=demo\n",
    "src/shared.ts":
      'export type {App} from "./server/private"; export const schema = {minLength:1};',
    "src/main.ts": `import type {App} from "./server/private";
      import {schema} from "./shared";
      import {ENV} from "./env-gen/nested/public";
      const title: App = ENV.TITLE; console.log(title,schema);`,
  });
  const result = await app.build();
  expect(JSON.stringify(result)).not.toContain("SERVER_PRIVATE");
  const server = await app.dev();
  expect((await server.transformRequest("/main.ts"))?.code).not.toContain("server/private");
  expect((await server.transformRequest("/shared.ts"))?.code).not.toContain("server/private");
  await expect(server.transformRequest("/server/private.ts")).rejects.toThrow("Server-only import");
  expect((await server.environments.ssr.transformRequest("/server/private.ts"))?.code).toContain(
    "SERVER_PRIVATE",
  );
});

test("development rejects a new server re-export on hot update and recovers after editing it out", async () => {
  const app = await application({
    "src/main.ts": 'import {token} from "./shared"; console.log(token);',
    "src/shared.ts": 'export const token = "before";',
  });
  const server = await app.dev();
  await server.transformRequest("/main.ts");
  expect((await server.transformRequest("/shared.ts"))?.code).toContain("before");
  await app.write("src/shared.ts", 'export {token} from "@/server/private";');
  await expect
    .poll(async () => server.transformRequest("/shared.ts").then(() => "", String))
    .toContain("src/main.ts -> src/shared.ts -> src/server/private.ts");
  await app.write("src/shared.ts", 'export const token = "after";');
  await expect
    .poll(async () => server.transformRequest("/shared.ts").then((r) => r?.code, String))
    .toContain("after");
});

test("custom guards trace aliased re-exports and allow erased contracts and sibling paths", async () => {
  const app = await application(
    {
      "src/main.ts":
        'import type {Report} from "@/engine/report"; import {value} from "./shared"; console.log(value as Report);',
      "src/shared.ts":
        'export type {Report} from "@/engine/report"; export {value} from "./engine-ui";',
      "src/engine-ui.ts": 'export const value = "public";',
      "src/engine/report.ts": 'export const value = "SERVER_PRIVATE"; export type Report = string;',
    },
    { serverOnly: ["src/engine/**"] },
  );
  expect(JSON.stringify(await app.build())).not.toContain("SERVER_PRIVATE");
  const server = await app.dev();
  await server.transformRequest("/main.ts");
  expect((await server.transformRequest("/shared.ts"))?.code).not.toContain("engine/report");
  await app.write("src/shared.ts", 'export {value} from "@/engine/report";');
  const trace = "src/main.ts -> src/shared.ts -> src/engine/report.ts";
  await expect
    .poll(() => server.transformRequest("/shared.ts").then(() => "", String))
    .toContain(trace);
  await expect(app.build()).rejects.toThrow(trace);
  await expect(server.transformRequest("/engine/report.ts?raw")).rejects.toThrow(
    "Server-only import",
  );
});

test.each(["packages/*/src/private/**", "../../packages/data/src/**/*.secret.ts"])(
  "workspace globs protect sibling packages using %s",
  async (pattern) => {
    const app = await application(
      {
        "../../package.json": '{"private":true,"workspaces":["apps/*","packages/*"]}',
        "package.json": '{"name":"reports"}',
        "src/main.ts": 'import {token} from "../../../packages/data/src"; console.log(token);',
        "../../packages/data/src/index.ts": 'export {token} from "./private/key.secret";',
        "../../packages/data/src/private/key.secret.ts": 'export const token = "SERVER_PRIVATE";',
      },
      { workspaceApp: true, serverOnly: [pattern] },
    );
    const trace =
      "src/main.ts -> ../../packages/data/src/index.ts -> ../../packages/data/src/private/key.secret.ts";
    await expect(app.build()).rejects.toThrow(trace);
    const server = await app.dev();
    await server.transformRequest("/main.ts");
    await expect(
      server.transformRequest("/@fs" + resolve(app.root, "../../packages/data/src/index.ts")),
    ).rejects.toThrow(trace);
  },
);

test("custom guards apply to browser workers and their dynamic imports", async () => {
  const app = await application(
    {
      "src/main.ts": 'new Worker(new URL("./worker.ts", import.meta.url), {type: "module"});',
      "src/worker.ts": 'import("@/importer/read").then(postMessage);',
      "src/importer/read.ts": 'export const token = "SERVER_PRIVATE";',
    },
    { serverOnly: ["src/importer/**"] },
  );
  const trace = "src/worker.ts -> src/importer/read.ts";
  await expect(app.build()).rejects.toThrow(trace);
  const server = await app.dev();
  await server.transformRequest("/main.ts");
  await expect(server.transformRequest("/worker.ts?worker_file&type=module")).rejects.toThrow(
    trace,
  );
});

async function workspace(files: Record<string, string>, options?: Options) {
  const app = await application(
    {
      "src/main.ts": 'import {token} from "@demo/shared"; console.log(token);',
      "packages/shared/package.json": JSON.stringify({
        name: "@demo/shared",
        type: "module",
        exports: "./src/index.ts",
      }),
      "packages/shared/src/index.ts": 'export * from "./server/token";',
      "packages/shared/src/server/token.ts": 'export const token = "SERVER_PRIVATE";',
      ...files,
    },
    options,
  );
  await mkdir(join(app.root, "node_modules/@demo"), { recursive: true });
  await symlink(
    join(app.root, "packages/shared"),
    join(app.root, "node_modules/@demo/shared"),
    "dir",
  );
  return app;
}

test("browser imports follow reexports in linked workspace source outside Vite's root", async () => {
  const app = await workspace({ "src/main.ts": 'import("@demo/shared").then(console.log);' });
  await expect(app.build()).rejects.toThrow(
    "src/main.ts -> packages/shared/src/index.ts -> packages/shared/src/server/token.ts",
  );
  const server = await app.dev();
  await server.transformRequest("/main.ts");
  await expect(
    server.transformRequest("/@fs" + join(app.root, "packages/shared/src/index.ts")),
  ).rejects.toThrow("packages/shared/src/server/token.ts");
});

test("a split Router component cannot import a server barrel", async () => {
  const app = await application({
    "src/main.ts": 'import {routeTree} from "./routeTree.gen"; console.log(routeTree);',
    "src/routes/index.tsx": `import {createFileRoute} from "@prinpo/stack/react";
      import {token} from "../shared";
      export const Route = createFileRoute("/")({component: () => <div>{token}</div>});`,
    "src/shared.ts": 'export {token} from "./server/private";',
  });
  await expect(app.build()).rejects.toThrow(
    "src/routes/index.tsx -> src/shared.ts -> src/server/private.ts",
  );
});

test("direct imports of a server-marked package entry are rejected before Vite serves optimized code", async () => {
  const app = await application({
    "src/main.ts": 'import {token} from "server-entry"; console.log(token);',
    "node_modules/server-entry/package.json": JSON.stringify({
      name: "server-entry",
      type: "module",
      exports: "./entry.server.js",
    }),
    "node_modules/server-entry/entry.server.js": 'export const token = "private";',
  });
  await expect(app.build()).rejects.toThrow("node_modules/server-entry/entry.server.js");
  const server = await app.dev();
  await expect(server.transformRequest("/main.ts")).rejects.toThrow(
    "node_modules/server-entry/entry.server.js",
  );
});

test("an optimized dependency cannot hide an import of a server Block", async () => {
  const app = await application({
    "src/main.ts": 'import {createJobsClient} from "shared-entry"; console.log(createJobsClient);',
    "node_modules/shared-entry/package.json": JSON.stringify({
      name: "shared-entry",
      type: "module",
      exports: "./index.js",
    }),
    "node_modules/shared-entry/index.js":
      'export {createJobsClient} from "@prinpo/stack/jobs/client";',
  });
  await expect(app.build()).rejects.toThrow("shared-entry/index.js -> @prinpo/stack/jobs/client");
  const server = await app.dev();
  const entry = await server.transformRequest("/main.ts");
  const url = entry?.code.match(/from "([^"]+shared-entry[^"]*)"/)?.[1];
  expect(url).toContain(".vite/deps/");
  await expect(server.transformRequest(url!)).rejects.toThrow("@prinpo/stack/jobs/client");
});

test("a new server-only glob invalidates a previously optimized linked package", async () => {
  const serverOnly: string[] = [];
  const app = await workspace(
    {
      "packages/shared/src/index.ts": 'export { token } from "./engine/report";',
      "packages/shared/src/engine/report.ts": 'export const token = "SERVER_PRIVATE";',
    },
    { serverOnly, preserveSymlinks: true, include: ["@demo/shared"] },
  );
  async function optimized(server: Awaited<ReturnType<typeof app.dev>>) {
    const entry = await server.transformRequest("/main.ts");
    const url = entry?.code.match(/from "([^"]+shared[^"]*)"/)?.[1];
    expect(url).toContain(".vite/deps/");
    return server.transformRequest(url!);
  }
  const first = await app.dev();
  expect((await optimized(first))?.code).toContain("SERVER_PRIVATE");
  await closeViteServer(first);

  serverOnly.push("packages/*/src/engine/**");
  await expect(app.build()).rejects.toThrow("packages/shared/src/engine/report.ts");
  await expect(optimized(await app.dev())).rejects.toThrow("packages/shared/src/engine/report.ts");
});

test.each([false, true])(
  "optimized workspace barrels remain protected with preserveSymlinks=%s",
  async (preserveSymlinks) => {
    const app = await workspace({}, { preserveSymlinks, include: ["@demo/shared"] });
    await expect(app.build()).rejects.toThrow("src/server/token.ts");
    const server = await app.dev();
    const entry = await server.transformRequest("/main.ts");
    const url = entry?.code.match(/from "([^"]+shared[^"]*)"/)?.[1];
    expect(url).toContain(".vite/deps/");
    await expect(server.transformRequest(url!)).rejects.toThrow("src/server/token.ts");
  },
);

test("an installed dependency cannot inline server code through a linked workspace barrel", async () => {
  const app = await workspace({
    "src/main.ts": 'import {token} from "entry"; console.log(token);',
    "node_modules/entry/package.json": JSON.stringify({
      name: "entry",
      type: "module",
      exports: "./index.js",
    }),
    "node_modules/entry/index.js": 'export * from "@demo/shared";',
  });
  const server = await app.dev();
  const entry = await server.transformRequest("/main.ts");
  const url = entry?.code.match(/from "([^"]+entry[^"]*)"/)?.[1];
  expect(url).toContain(".vite/deps/");
  await expect(server.transformRequest(url!)).rejects.toThrow("src/server/token.ts");
});

test.each(["env/server", "custom/backend"])(
  "protects raw server files from %s",
  async (serverEnv) => {
    const app = await application(
      {
        "src/main.ts": `import value from "../${serverEnv}/.env?raw"; console.log(value);`,
        [serverEnv + "/.env"]: "TEST=SERVER_PRIVATE",
      },
      { serverEnv: "custom/backend" },
    );
    await expect(app.build()).rejects.toThrow("Use a public accessor generated by env/client");
    const server = await app.dev();
    await expect(server.transformRequest("/main.ts")).rejects.toThrow("Server-only import");
  },
);

test("literal asset URLs cannot embed private source, even with no JS import", async () => {
  const app = await application({
    "src/main.ts": 'console.log(new URL("./server/private.ts", import.meta.url));',
  });
  await expect(app.build()).rejects.toThrow("src/main.ts -> src/server/private.ts");
  const server = await app.dev();
  await expect(server.transformRequest("/main.ts")).rejects.toThrow("src/server/private.ts");
});

test("a server segment in a flat route filename and example URL text are browser-safe", async () => {
  const app = await application({
    "src/main.ts":
      'import {routeTree} from "./routeTree.gen"; console.log(routeTree, \'new URL("./server/private.ts", import.meta.url)\');',
    "src/routes/admin.server.status.tsx":
      'import {createFileRoute} from "@prinpo/stack/react"; export const Route = createFileRoute("/admin/server/status")({component: () => <div>Status</div>});',
  });
  await app.build();
});

test("browser worker bundles use the same import protection", async () => {
  const app = await application({
    "src/main.ts": 'new Worker(new URL("./worker.ts", import.meta.url), {type: "module"});',
    "src/worker.ts": 'import {token} from "./server/private"; postMessage(token);',
  });
  await expect(app.build()).rejects.toThrow("src/worker.ts -> src/server/private.ts");
});

test.each([
  "./server/private?raw",
  "./token.server",
  "./env-gen/server",
  "./env-gen/nested/backend",
  "db",
  "node:fs",
  "bun:sqlite",
  "@prinpo/stack/server",
  "@prinpo/stack/assets",
  "@prinpo/stack/readiness",
  "@prinpo/stack/auth/api",
  "@prinpo/stack/auth/cookies",
  "@prinpo/stack/auth/social-providers",
  "@prinpo/stack/env/server",
  "@prinpo/stack/database/sqlite-core",
  "@prinpo/stack/auth/plugins",
  "@prinpo/stack/jobs/client",
  "@prinpo/stack/logger/elysia",
  "@prinpo/stack/i18n/server",
  "@prinpo/stack/email",
  "@prinpo/stack/email/nodemailer",
  "@prinpo/stack/forms/elysia",
])("browser builds reject runtime imports of %s", async (specifier) => {
  const app = await application({
    "src/main.ts": `import "${specifier}";`,
    "src/env-gen/server.ts": "export const ENV = {};",
    "src/env-gen/nested/backend.ts": "export const ENV = {};",
    "src/token.server.mts": 'export const token = "private";',
  });
  await expect(app.build()).rejects.toThrow(
    /Server-only import in browser code:[\s\S]*src\/main.ts[\s\S]*import type/,
  );
});

test.each([true, false])(
  "links to server code stay private with preserveSymlinks=%s",
  async (preserveSymlinks) => {
    const app = await application(
      {
        "src/main.ts": 'import {token} from "./shared"; console.log(token);',
      },
      { preserveSymlinks },
    );
    await symlink("server/private.ts", join(app.root, "src/shared.ts"));
    await expect(app.build()).rejects.toThrow("src/server/private.ts");
    const server = await app.dev();
    await expect(server.transformRequest("/main.ts")).rejects.toThrow("src/server/private.ts");
  },
);

test("a server path stays private when the file links outside the server tree", async () => {
  const app = await application({
    "src/main.ts": 'import "./server/link";',
    "src/shared.ts": 'console.log("SERVER_PRIVATE");',
  });
  await symlink("../shared.ts", join(app.root, "src/server/link.ts"));
  await expect(app.build()).rejects.toThrow("src/server/link");
  const server = await app.dev();
  await expect(server.transformRequest("/main.ts")).rejects.toThrow("src/server/link");
});

test.each(["env/server", "custom/backend", "env/common"])(
  "symlinked server ENV rejects imports through %s",
  async (dir) => {
    const app = await application(
      {
        "src/main.ts": `import env from "../${dir}/.env?raw";console.log(env);`,
        "env/common/.env": "TOKEN=SERVER_PRIVATE",
      },
      { serverEnv: "custom/backend" },
    );
    await symlink("common", join(app.root, "env/server"), "dir");
    await mkdir(join(app.root, "custom"));
    await symlink("../env/common", join(app.root, "custom/backend"), "dir");
    await expect(app.build()).rejects.toThrow("Use a public accessor");
    const server = await app.dev();
    await expect(server.transformRequest("/main.ts")).rejects.toThrow("Server-only import");
  },
);

test("an optimized package symlink cannot expose a server entry", async () => {
  const app = await application(
    {
      "src/main.ts": 'import {token} from "@demo/private"; console.log(token);',
      "src/server/package.json": JSON.stringify({
        name: "@demo/private",
        type: "module",
        exports: "./private.ts",
      }),
    },
    { preserveSymlinks: true, include: ["@demo/private"] },
  );
  await mkdir(join(app.root, "node_modules/@demo"), { recursive: true });
  await symlink(join(app.root, "src/server"), join(app.root, "node_modules/@demo/private"), "dir");
  await expect(app.build()).rejects.toThrow("src/server/private.ts");
  const server = await app.dev();
  await expect(server.transformRequest("/main.ts")).rejects.toThrow("src/server/private.ts");
});

test("an optimized workspace package cannot link into a server directory", async () => {
  const app = await workspace(
    {
      "packages/shared/src/index.ts": 'export { token } from "./shared";',
    },
    { preserveSymlinks: true, include: ["@demo/shared"] },
  );
  await symlink("server/token.ts", join(app.root, "packages/shared/src/shared.ts"));
  await expect(app.build()).rejects.toThrow("src/server/token.ts");
  const server = await app.dev();
  const entry = await server.transformRequest("/main.ts");
  const url = entry?.code.match(/from "([^"]+shared[^"]*)"/)?.[1];
  expect(url).toContain(".vite/deps/");
  await expect(server.transformRequest(url!)).rejects.toThrow("src/server/token.ts");
});

test.each(["", "?inline", "?no-inline"])(
  "CSS and HTML cannot publish server source as assets (%s)",
  async (query) => {
    const app = await application({
      "src/main.ts": 'import "./style.css";',
      "src/style.css": `body { background: url("./server/private.ts${query}"); }`,
    });
    await expect(app.build()).rejects.toThrow("src/server/private.ts");
    await app.write("src/index.html", `<img src="./server/private.ts${query}">`);
    await expect(app.build()).rejects.toThrow("src/server/private.ts");
    const server = await app.dev();
    await expect(server.transformRequest("/style.css")).rejects.toThrow("src/server/private.ts");
    await expect(
      server.transformIndexHtml("/index.html", `<img src="./server/private.ts${query}">`),
    ).rejects.toThrow("src/server/private.ts");
  },
);

test("ordinary shared symlinks, image URLs and comments remain browser-safe", async () => {
  const app = await application(
    {
      "src/index.html":
        '<!-- <img src="./server/private.ts"> --><img src="./public-link.svg"><script type="module" src="/main.ts"></script>',
      "src/main.ts": 'import "./style.css";import "./shared";',
      "src/message.ts": 'console.log("public");',
      "src/style.css": '/* url("./server/private.ts") */body{background:url(./public-link.svg)}',
      "src/logo.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    },
    { preserveSymlinks: true },
  );
  await symlink("message.ts", join(app.root, "src/shared.ts"));
  await symlink("logo.svg", join(app.root, "src/public-link.svg"));
  await app.build();
});
