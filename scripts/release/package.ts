import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { devDependencies } from "../../package.json";
import stack from "../../packages/stack/package.json";
import { generateDashboard } from "../../packages/stack/scripts/generate-dashboard";
import { generateDatabaseExports } from "../../packages/stack/scripts/generate-database-exports";
import { generateVite } from "../../packages/stack/scripts/generate-vite";
import { command } from "./command";
import { documentedExample } from "./documentation";
import { validateInitializer } from "./initializer";
import { staticExample } from "./static";
import { validateWorkspace } from "./workspace";

const source = fileURLToPath(new URL("../../packages/stack/", import.meta.url));

export async function preparePackage(output: string, version: string) {
  const stage = await mkdtemp(join(tmpdir(), "stack-pack-"));
  try {
    await mkdir(output, { recursive: true });
    const manifest = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
    manifest.version = version;
    for (const field of ["scripts", "workspaces", "devDependencies", "devEngines", "overrides"])
      delete manifest[field];
    await writeFile(join(stage, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
    for (const specifier of Object.values({
      ...manifest.dependencies,
      ...manifest.peerDependencies,
      ...manifest.optionalDependencies,
    })) {
      if (/^(workspace:|catalog:|file:|link:)/.test(String(specifier)))
        throw new Error(`Cannot publish a local dependency: ${String(specifier)}`);
    }
    for (const file of [...manifest.files, "README.md"])
      await cp(join(source, file), join(stage, file), {
        recursive: true,
        filter: (path) =>
          path !== join(source, "src/generated") && path !== join(source, "src/database/generated"),
      });
    await cp(resolve(source, "../../LICENSE"), join(stage, "LICENSE"));
    await generateDashboard(join(stage, "src/generated"));
    await generateVite(stage);
    await generateDatabaseExports(join(stage, "src/database/generated"));
    const tarball = join(output, `prinpo-stack-${version}.tgz`);
    command(["bun", "pm", "pack", "--ignore-scripts", "--filename", tarball], stage);
    const checksum = createHash("sha256")
      .update(await readFile(tarball))
      .digest("hex");
    await writeFile(join(output, "SHA256SUMS"), `${checksum}  ${basename(tarball)}\n`);
    return tarball;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

/** Exercise an installed tarball, never a workspace link or a parent node_modules. */
export async function validatePackage(tarball: string, version: string) {
  const consumer = await mkdtemp(join(tmpdir(), "stack-consumer-"));
  const env: NodeJS.ProcessEnv = { ...process.env, VARLOCK_TELEMETRY_DISABLED: "1", NO_COLOR: "1" };
  delete env.NODE_PATH;
  try {
    const manifest = {
      private: true,
      type: "module",
      dependencies: { "@prinpo/stack": resolve(tarball) },
    };
    await writeFile(join(consumer, "package.json"), JSON.stringify(manifest));
    command(["bun", "install", "--ignore-scripts", "--omit", "peer"], consumer, env);
    command(
      [
        "bun",
        "--no-env-file",
        fileURLToPath(new URL("./documentation.ts", import.meta.url)),
        join(consumer, "node_modules/@prinpo/stack"),
      ],
      consumer,
      env,
    );
    await writeFile(
      join(consumer, "backend.ts"),
      `import { Elysia } from "@prinpo/stack/server";
import { eq, sql, defineRelations } from "@prinpo/stack/database";
import { eq as upstreamEq } from "drizzle-orm";
import { loadServerEnv } from "@prinpo/stack/env/server";
import { isStructuredApiError } from "@prinpo/stack/logger/client";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
let reactInstalled = false;
try { require.resolve("react"); reactInstalled = true; } catch {}
if (reactInstalled) throw new Error("Backend-only validation must run without React");
const formsBuild = await Bun.build({
  entrypoints: ["forms", "forms/typebox", "forms/zod"].map(path => require.resolve("@prinpo/stack/" + path)),
  target: "browser", metafile: true,
});
if (!formsBuild.success) throw new AggregateError(formsBuild.logs, "Forms browser build failed");
for (const path of Object.keys(formsBuild.metafile.inputs)) {
  if (["/elysia/", "/bullmq/", "/react/", "/drizzle-orm/", "/forms/elysia.ts"].some(part => path.includes(part)))
    throw new Error("Unexpected forms dependency: " + path);
}
const pkg = await import("@prinpo/stack/package.json");
if (pkg.version !== ${JSON.stringify(version)}) throw new Error("Wrong package version");
if(eq !== upstreamEq || typeof sql !== "function" || typeof defineRelations !== "function") throw new Error("Broken database core forwarding");
for (const path of Object.keys(pkg.exports).filter(path=>!path.includes("*"))) require.resolve("@prinpo/stack" + path.slice(1));
const upstreamRoot=dirname(require.resolve("drizzle-orm"));
for(const path of new Bun.Glob("**/*.js").scanSync({cwd:upstreamRoot,onlyFiles:true})) {
  if(!path.split("/").includes("node_modules")) require.resolve("@prinpo/stack/database/"+path.slice(0,-3));
}
if (!(await readFile(require.resolve("@prinpo/stack/env/defaults"), "utf8")).includes("APP_ENV")) throw new Error("Missing defaults");
await loadServerEnv();
const response = await new Elysia().get("/health", () => "packed").handle(new Request("http://localhost/health"));
if (await response.text() !== "packed" || isStructuredApiError(null)) throw new Error("Broken backend");
`,
    );
    command(["bun", "--no-env-file", "backend.ts"], consumer, env);
    const packageRoot = join(consumer, "node_modules/@prinpo/stack");
    await mkdir(join(consumer, "src"), { recursive: true });
    await writeFile(
      join(consumer, "src/email.ts"),
      `${await documentedExample(packageRoot, "email.md", "Send a notification", "ts")}
import nodemailer, { createTransport } from "@prinpo/stack/email/nodemailer";
if (nodemailer.createTransport !== createTransport) throw new Error("Broken Nodemailer forwarding");
const transport = createTransport({ jsonTransport: true });
const info = await transport.sendMail({ from: "sender@example.test", to: "ada@example.test", text: "local" });
if (!info.message) throw new Error("Missing native Nodemailer transport");
`,
    );
    command(["bun", "--no-env-file", "src/email.ts"], consumer, env);
    const forms = await documentedExample(packageRoot, "forms.md", "Try a complete request", "ts");
    await writeFile(join(consumer, "src/forms.ts"), forms);
    command(["bun", "--no-env-file", "src/forms.ts"], consumer, { ...env, NODE_ENV: "production" });
    const cli = join(consumer, "node_modules/.bin/stack");
    if (!command([cli, "--version"], consumer, env).includes(version))
      throw new Error("Installed CLI reports the wrong version");
    if (command([cli, "i18n", "--version"], consumer, env).trim() !== stack.dependencies.gt)
      throw new Error("Installed i18n command reports the wrong GT version");

    // Add the application's UI peers and toolchain only after backend-only validation.
    const documentedManifest = JSON.parse(
      await documentedExample(packageRoot, "application-patterns.md", "package.json", "json"),
    );
    documentedManifest.dependencies["@prinpo/stack"] = resolve(tarball);
    await writeFile(join(consumer, "package.json"), JSON.stringify(documentedManifest));
    await writeFile(
      join(consumer, "bunfig.toml"),
      await documentedExample(packageRoot, "application-patterns.md", "bunfig.toml", "toml"),
    );
    await writeFile(
      join(consumer, "tsconfig.json"),
      await documentedExample(packageRoot, "application-patterns.md", "tsconfig.json", "json"),
    );
    command(["bun", "install", "--ignore-scripts"], consumer, env);
    command(
      [
        "node",
        "--input-type=module",
        "-e",
        `
      import {stack, stackImports, stackTooling} from "@prinpo/stack/vite";
      if(!stack({api:true}).length || !stackImports().paths.length || !stackTooling().lint.options.typeCheck)
        throw new Error("Missing Vite+ integration");
    `,
      ],
      consumer,
      env,
    );
    await validateInitializer(tarball, version, cli, env);
    await writeFile(
      join(consumer, "src/index.html"),
      await documentedExample(packageRoot, "frontend.md", "Browser entry and mounting", "html"),
    );
    await writeFile(
      join(consumer, "src/main.tsx"),
      await documentedExample(packageRoot, "frontend.md", "Browser entry and mounting", "tsx"),
    );
    await writeFile(
      join(consumer, "vite.config.ts"),
      await documentedExample(packageRoot, "frontend.md", "Vite configuration", "ts"),
    );
    await mkdir(join(consumer, "src/routes"), { recursive: true });
    await writeFile(
      join(consumer, "src/routes/__root.tsx"),
      'import { createRootRoute } from "@prinpo/stack/react"; export const Route = createRootRoute();',
    );
    command([cli, "build"], consumer, env);
    // Exercise both the Node config bundle and Bun's source plugins outside the workspace.
    await writeFile(
      join(consumer, "src/denied.ts"),
      'new URL("./index.html", import.meta.url); export * from "@prinpo/stack/server";',
    );
    command(
      [
        "node",
        "--input-type=module",
        "-e",
        `
      import {build} from "vite";
      import {rejects} from "node:assert/strict";
      await rejects(build({logLevel:"silent", build:{write:false, rolldownOptions:{input:"src/denied.ts"}}}),
        /Server-only import in browser code: @prinpo\\/stack\\/server/);
    `,
      ],
      consumer,
      env,
    );
    await writeFile(
      join(consumer, "dev-probe.ts"),
      `
import {createServer} from "vite";
import {rejects} from "node:assert/strict";
const server=await createServer({server:{host:"127.0.0.1",port:0,strictPort:false},optimizeDeps:{force:true}});
try {
  await server.listen();
  // Transform the installed wrapper immediately: a browser can request it before
  // the initial scan discovers Router. Waiting for scanProcessing hides the race.
  const early=await server.transformRequest("/@fs"+process.cwd()+"/node_modules/@prinpo/stack/src/react.tsx");
  if(!early)throw new Error("Missing cold-start Stack mounting helper");
  if(!early.code.includes("@tanstack_react-router.js"))throw new Error("Cold start serves unoptimized Router and its CommonJS useSyncExternalStoreWithSelector dependency");
  await rejects(server.transformRequest("/denied.ts"), /Server-only import in browser code: @prinpo\\/stack\\/server/);
  await rejects(server.transformRequest("/@fs"+process.cwd()+"/node_modules/@prinpo/stack/src/server.ts"), /Server-only import/);
  const origin=server.resolvedUrls.local[0];
  await fetch(new URL("/",origin));
  const entry=await (await fetch(new URL("/main.tsx",origin))).text();
  const wrapper=entry.match(/from "([^"]+react\\.tsx[^"]*)"/);
  if(!wrapper)throw new Error("Missing documented Stack mounting helper");
  const module=await (await fetch(new URL(wrapper[1],origin))).text();
  if(/from "[^"]*node_modules\\/react-dom\\/client\\.js/.test(module))throw new Error("Browser receives raw CommonJS react-dom/client without createRoot export");
  if(!module.includes("react-dom_client.js"))throw new Error("React DOM client was not optimized");
  if(!module.includes("__vite__cjsImport"))throw new Error("Missing React DOM CommonJS interop");
} finally {
  await server.waitForRequestsIdle();
  for(const environment of Object.values(server.environments)) {
    await environment.depsOptimizer?.scanProcessing;
    for(const dep of Object.values(environment.depsOptimizer?.metadata.discovered??{}))await dep.processing;
  }
  await server.close();
}
`,
    );
    command(["bun", "--no-env-file", "dev-probe.ts"], consumer, env);
    await rm(join(consumer, "dev-probe.ts"));
    await rm(join(consumer, "src/denied.ts"));
    await readFile(join(consumer, "dist/client/index.html"));
    command([join(consumer, "node_modules/.bin/tsc"), "--noEmit"], consumer, env);
    await staticExample(consumer, packageRoot);
    command([cli, "build"], consumer, env);
    command([join(consumer, "node_modules/.bin/tsc"), "--noEmit"], consumer, env);
    const guide = await readFile(
      join(consumer, "dist/client/docs/upgrades/0.2.0/index.html"),
      "utf8",
    );
    if (
      !guide.includes("<title>Guide to upgrades/0.2.0</title>") ||
      !guide.includes("<h1>Guide to upgrades/0.2.0</h1>")
    )
      throw new Error("Missing packed static route metadata or loader data");
    await rm(join(consumer, "stack.config.ts"));
    await validateDatabaseConsumer(consumer, cli, {
      ...env,
      DATABASE_URL: "sqlite://consumer.sqlite",
    });
    await validateWorkspace(tarball, version);
  } finally {
    await rm(consumer, { recursive: true, force: true });
  }
}

/** Qualify native Drizzle imports and source-free production migration in a packed consumer. */
async function validateDatabaseConsumer(consumer: string, cli: string, env: NodeJS.ProcessEnv) {
  const manifest = JSON.parse(await readFile(join(consumer, "package.json"), "utf8"));
  await writeFile(
    join(consumer, "package.json"),
    JSON.stringify({
      ...manifest,
      devDependencies: {
        ...manifest.devDependencies,
        "@types/bun": devDependencies["@types/bun"],
        typescript: devDependencies.typescript,
      },
    }),
  );
  command(["bun", "install", "--ignore-scripts"], consumer, env);
  await mkdir(join(consumer, "env/server"), { recursive: true });
  await mkdir(join(consumer, "src/server"), { recursive: true });
  await writeFile(
    join(consumer, "env/server/.env.schema"),
    "# @redact=false @preventLeaks=false\n# ---\n# @dynamic\nDATABASE_URL=sqlite://consumer.sqlite\n",
  );
  await writeFile(
    join(consumer, "drizzle.config.ts"),
    `import {defineConfig} from "@prinpo/stack/database"; import {ENV} from "@prinpo/stack/env"; export default defineConfig({dialect:"sqlite",schema:"./schema.ts",dbCredentials:{url:ENV.DATABASE_URL}});`,
  );
  await writeFile(
    join(consumer, "schema.ts"),
    `import {sqliteTable,integer,text} from "@prinpo/stack/database/sqlite-core"; export const notes=sqliteTable("notes",{id:integer().primaryKey(),text:text().notNull()});`,
  );
  await writeFile(
    join(consumer, "database.types.ts"),
    `import {defineRelations, type InferSelectModel} from "@prinpo/stack/database";
import {drizzle} from "@prinpo/stack/database/bun-sql/sqlite";
import {defineConfig} from "@prinpo/stack/database";
import {createInsertSchema} from "@prinpo/stack/database/zod";
import {notes} from "./schema";
const validation=createInsertSchema(notes).pick({text:true});
const parsed:{text:string}=validation.parse({text:"typed"});void parsed;
const config=defineConfig({dialect:"sqlite",schema:"./schema.ts"});
const output:"./migrations"=config.out;void output;
// @ts-expect-error Migration output belongs to Stack.
defineConfig({dialect:"sqlite",out:"./other"});
const db=drizzle.mock({relations:defineRelations({notes})});
const row:InferSelectModel<typeof notes>={id:1,text:"typed"};
const expected:{id:number;text:string}=row;
const result:Promise<typeof expected[]>=db.query.notes.findMany().execute();
void result;
// @ts-expect-error Native schema inference rejects a numeric note.
db.insert(notes).values({text:42});
`,
  );
  command(
    [
      join(consumer, "node_modules/.bin/tsc"),
      "--ignoreConfig",
      "--noEmit",
      "--strict",
      "--skipLibCheck",
      "--target",
      "esnext",
      "--module",
      "preserve",
      "--moduleResolution",
      "bundler",
      "--types",
      "bun",
      "database.types.ts",
    ],
    consumer,
    env,
  );
  await writeFile(
    join(consumer, "src/server/index.ts"),
    `import {createServer} from "node:net";
import {once} from "node:events";
import {SQL} from "bun";
import {drizzle} from "@prinpo/stack/database/bun-sql/sqlite";
import {defineRelations} from "@prinpo/stack/database";
import {createInsertSchema} from "@prinpo/stack/database/zod";
import {Elysia,startServer} from "@prinpo/stack/server";
import {ENV} from "@prinpo/stack/env";
import {notes} from "../../schema";
const probe=createServer(); probe.listen(0,"127.0.0.1"); await once(probe,"listening");
const address=probe.address(); if(!address || typeof address==="string") throw new Error("No port");
process.env.PORT=String(address.port); await new Promise<void>(done=>probe.close(()=>done()));
const app=await startServer(async()=>{
const client=new SQL(ENV.DATABASE_URL); const db=drizzle({client,relations:defineRelations({notes})});
await db.insert(notes).values({id:1,text:"packed database"}).onConflictDoNothing();
return {app:new Elysia().get("/api/notes",()=>db.query.notes.findMany()).post("/api/validate",({body})=>body,{body:createInsertSchema(notes).pick({text:true})}).onStop(async()=>{await client.close();})};
},{env:{client:false}});
try { const rows=await (await fetch(new URL("/api/notes",app.server!.url))).json();
if(JSON.stringify(rows)!==JSON.stringify([{id:1,text:"packed database"}])) throw new Error("Broken packed database");
const validated=await fetch(new URL("/api/validate",app.server!.url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({text:"valid",id:99})});
if(JSON.stringify(await validated.json())!==JSON.stringify({text:"valid"})) throw new Error("Broken forwarded Zod validation");
} finally {await app.stop();}
`,
  );
  command([cli, "db", "generate", "--name", "initial"], consumer, env);
  command([cli, "build"], consumer, env);
  for (const name of ["src/server", "schema.ts", "drizzle.config.ts", "migrations"])
    await rm(join(consumer, name), { recursive: true });
  command([cli, "start"], consumer, env);
  command(["bun", "--no-env-file", "dist/server/index.js"], consumer, {
    ...env,
    NODE_ENV: "production",
  });
}

if (import.meta.main) {
  const output = resolve(process.argv[2] ?? "dist/package");
  const tarball = await preparePackage(output, stack.version);
  await validatePackage(tarball, stack.version);
  console.log(`Validated ${tarball}`);
}
