import { join, resolve } from "node:path";

import { devDependencies } from "../../package.json";

export const apps = ["web", "auth", "external", "jobs"] as const;

/** Keep all fixture imports in the consumer, including the shared packages. */
export async function writeWorkspace(root: string, tarball: string) {
  const write = (path: string, value: string | object) =>
    Bun.write(join(root, path), typeof value === "string" ? value : JSON.stringify(value));
  await write("package.json", {
    private: true,
    workspaces: ["apps/*", "packages/*"],
    overrides: { vite: devDependencies.vite },
  });
  await write("bunfig.toml", 'env = false\n[install]\nlinker = "hoisted"\n');
  for (const name of ["messages", "labels"]) {
    await write(`packages/${name}/package.json`, {
      name: "@fixture/" + name,
      private: true,
      type: "module",
      exports: "./index.ts",
      dependencies: name === "messages" ? { "@fixture/labels": "workspace:*" } : {},
    });
  }
  await write("packages/labels/index.ts", 'export const label = "packed workspace";');
  await write("packages/messages/index.ts", 'export { label as message } from "@fixture/labels";');
  for (const app of apps) {
    await write(`apps/${app}/package.json`, {
      name: "@fixture/" + app,
      private: true,
      type: "module",
      dependencies: {
        "@prinpo/stack": resolve(tarball),
        "@fixture/messages": "workspace:*",
        ...(app === "web" && {
          react: devDependencies.react,
          "react-dom": devDependencies["react-dom"],
        }),
      },
      ...(app === "web" && {
        devDependencies: { vite: devDependencies.vite, "vite-plus": devDependencies["vite-plus"] },
      }),
    });
    if (app === "web") continue;
    await write(
      `apps/${app}/env/server/.env.schema`,
      `# @redact=false @preventLeaks=false
# ---
# @dynamic @required
DATABASE_URL=
${app === "jobs" ? "# @dynamic @required\nJOBS_REDIS_URL=" : ""}`,
    );
    await write(
      `apps/${app}/src/server/index.ts`,
      `
import { startServer } from "@prinpo/stack/server";
await startServer(() => import("./app"));
`,
    );
  }

  await write(
    "apps/web/src/index.html",
    '<!doctype html><html><head><title>Release</title></head><body><script type="module" src="/main.ts"></script></body></html>',
  );
  await write(
    "apps/web/src/main.ts",
    'import { message } from "@fixture/messages"; document.body.textContent = message;',
  );
  await write(
    "apps/web/src/routes/__root.tsx",
    'import {createRootRoute} from "@prinpo/stack/react"; export const Route = createRootRoute();',
  );
  await write(
    "apps/web/vite.config.ts",
    `
import {stack} from "@prinpo/stack/vite";
export default { plugins: [stack({ api: { routes: ["/session", "/reports/*"] } })] };
`,
  );
  await write(
    "apps/web/proxy.ts",
    `
import assert from "node:assert/strict";
import {createServer} from "vite";
const target = Bun.serve({hostname:"127.0.0.1",port:0,fetch(req) {
  const url = new URL(req.url);
  return new Response("backend:" + url.pathname + url.search);
}});
process.env.PORT = String(target.port);
const vite = await createServer({server:{host:"127.0.0.1",port:0},optimizeDeps:{noDiscovery:true,include:[]}});
try {
  await vite.listen();
  const get = async path => (await fetch(new URL(path, vite.resolvedUrls.local[0]), {signal:AbortSignal.timeout(5000)})).text();
  for (const path of ["/session?x=1", "/reports/42?x=2", "/api/health"])
    assert.equal(await get(path), "backend:" + path);
  for (const path of ["/sessions", "/session/edit", "/reports2/42"])
    assert.doesNotMatch(await get(path), /^backend:/);
} finally { await vite.close(); target.stop(true); }
`,
  );

  await write(
    "apps/auth/src/server/auth/config.ts",
    `
import { drizzleAdapter } from "@prinpo/stack/auth/adapters/drizzle";
export const authOptions = {
  database: drizzleAdapter({}, { provider: "sqlite" }),
  emailAndPassword: { enabled: true },
};
`,
  );
  await write(
    "apps/auth/drizzle.config.ts",
    `
import { defineConfig } from "@prinpo/stack/database";
import { ENV } from "@prinpo/stack/env";
export default defineConfig({dialect:"sqlite",schema:"./src/server/database/auth.generated.ts",dbCredentials:{url:ENV.DATABASE_URL}});
`,
  );
  await write(
    "apps/auth/src/server/app.ts",
    `
import { SQL } from "bun";
import { betterAuth, createAuthHelpers } from "@prinpo/stack/auth";
import { drizzleAdapter } from "@prinpo/stack/auth/adapters/drizzle";
import { drizzle } from "@prinpo/stack/database/bun-sql/sqlite";
import { ENV } from "@prinpo/stack/env";
import { Elysia } from "@prinpo/stack/server";
import { authOptions } from "./auth/config";
import * as schema from "./database/auth.generated";
const client = new SQL(ENV.DATABASE_URL);
const db = drizzle({client, relations:schema.authRelations});
const auth = betterAuth({
  ...authOptions, secret:process.env.BETTER_AUTH_SECRET, baseURL:ENV.APP_ORIGIN,
  trustedOrigins:[ENV.APP_ORIGIN, process.env.WEB_ORIGIN],
  database:drizzleAdapter(db, {provider:"sqlite",schema}),
});
const setup = new Elysia().use(createAuthHelpers(auth).elysia());
export const app = new Elysia().use(setup)
  .get("/session", ({user}) => user.email, {auth:true})
  .onStop(() => client.close());
`,
  );

  await write(
    "apps/external/stack.config.ts",
    `
export default {
  database: "external",
  standalone: { entries: { provision: "src/operator/provision.ts" }, assets: ["templates/*.txt"] },
};
`,
  );
  await write(
    "apps/external/drizzle.config.ts",
    'throw new Error("External database config executed");',
  );
  await write("apps/external/templates/release.txt", "private template");
  await write(
    "apps/external/src/operator/provision.ts",
    `
import { Database } from "bun:sqlite";
import { message } from "@fixture/messages";
import { readServerAsset } from "@prinpo/stack/assets";
const template = (await readServerAsset("templates/release.txt")).toString();
const db = new Database(process.env.DATABASE_URL);
try {
  db.run("CREATE TABLE release (value TEXT)");
  db.run("INSERT INTO release VALUES (?)", [message + ":" + template + ":" + process.argv.at(-1)]);
} finally { db.close(); }
`,
  );
  await write(
    "apps/external/src/server/app.ts",
    `
import { Database } from "bun:sqlite";
import { ENV } from "@prinpo/stack/env";
import { Elysia } from "@prinpo/stack/server";
const db = new Database(ENV.DATABASE_URL, {readonly:true});
export const app = new Elysia().get("/reports/current", () => db.query("SELECT value FROM release").get())
  .onStop(() => db.close());
`,
  );

  await write(
    "apps/jobs/drizzle.config.ts",
    `
import { defineConfig } from "@prinpo/stack/database";
import { ENV } from "@prinpo/stack/env";
export default defineConfig({ dialect:"postgresql", schema:"./schema.ts", dbCredentials:{url:ENV.DATABASE_URL} });
`,
  );
  await write(
    "apps/jobs/schema.ts",
    `
import { pgTable, text } from "@prinpo/stack/database/pg-core";
export const receipts = pgTable("receipts", { value:text().primaryKey() });
`,
  );
  await write(
    "apps/jobs/src/server/jobs.ts",
    `
import { SQL } from "bun";
import { message } from "@fixture/messages";
import { ENV } from "@prinpo/stack/env";
import { defineJob, defineQueue, z } from "@prinpo/stack/jobs";
const save = defineJob({
  input:z.object({ id:z.string() }),
  handler:async ({data}) => {
    const db = new SQL(ENV.DATABASE_URL);
    try {
      const [row] = await db\`INSERT INTO receipts (value) VALUES (\${message + ":" + data.id}) RETURNING value\`;
      return row.value;
    } finally { await db.close(); }
  },
});
export const jobs = { queues:{ receipts:defineQueue("receipts",{jobs:{save}}) }, connection:{url:ENV.JOBS_REDIS_URL} };
`,
  );
  await write(
    "apps/jobs/src/server/worker.ts",
    `
import { startJobsWorker } from "@prinpo/stack/jobs";
await startJobsWorker(() => import("./jobs"));
`,
  );
  await write(
    "apps/jobs/src/server/app.ts",
    `
import { Elysia } from "@prinpo/stack/server";
import { jobsPlugin } from "@prinpo/stack/jobs/elysia";
import { jobs } from "./jobs";
const setup = new Elysia().use(jobsPlugin(jobs));
export const app = new Elysia().use(setup)
  .post("/api/receipt", ({jobs}) => jobs.receipts.run.save({id:"released"}, {timeoutMs:10000}));
`,
  );
}
