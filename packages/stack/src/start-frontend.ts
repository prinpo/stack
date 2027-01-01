import { hasProductionDatabase, migrateProductionDatabase } from "./database/startup";
import { injectClientEnv } from "./env/html";
import { loadServerEnv, readClientEnv, readServerConnection } from "./env/server";
import { prepareServerPort } from "./ports";
import { type ServeAppPluginsOptions, createSpaHandler } from "./spa";
import { assertStartupAllowed } from "./startup-guard";

/** Serve a built SPA with startup-only public configuration, without an Elysia app. */
export async function startFrontend({
  onHtmlReady,
}: Pick<ServeAppPluginsOptions, "onHtmlReady"> = {}) {
  assertStartupAllowed();
  using listener = await prepareServerPort();
  const database = await hasProductionDatabase();
  const config = database
    ? await loadServerEnv({ client: false })
    : (listener ?? (await readServerConnection()));
  if (database) await migrateProductionDatabase();
  const snapshot = await readClientEnv({ profile: config.profile });
  const serve = await createSpaHandler({
    transformIndexHtml: (html) => injectClientEnv(html, snapshot.clientValues, snapshot.clientKeys),
    onHtmlReady,
  });
  const server = Bun.serve({
    development: false,
    reusePort: false,
    hostname: config.host,
    port: config.port,
    async fetch(request) {
      return (await serve(request)) ?? new Response("Not Found", { status: 404 });
    },
  });
  console.log(`App listening at ${server.url}`);
  return server;
}

if (import.meta.main) await startFrontend();
