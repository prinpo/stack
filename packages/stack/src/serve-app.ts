import { type AnyElysia, Elysia, NotFoundError } from "elysia";

import { onAvailablePort } from "./ports";
import { type ServeAppPluginsOptions, createSpaHandler } from "./spa";
import { assertStartupAllowed } from "./startup-guard";

export type { ServeAppPluginsOptions } from "./spa";

/** Serve a built SPA on the same origin as an ordinary Elysia application. */
export async function serveAppPlugin(options: ServeAppPluginsOptions = {}) {
  const serve = await createSpaHandler(options);
  return new Elysia({ name: "prinpo:serve-app", seed: [options.assets, options.apiPrefix] }).all(
    "/*",
    async ({ request }) => {
      const response = await serve(request);
      if (!response) throw new NotFoundError();
      return response;
    },
  );
}

type ServeAppOptions = {
  port?: number;
  isProduction: boolean;
} & ServeAppPluginsOptions;
export function serveApp(
  app: AnyElysia,
  { port = 3000, isProduction, ...serveAppPluginOptions }: ServeAppOptions,
) {
  assertStartupAllowed();
  if (isProduction) {
    app.use(serveAppPlugin(serveAppPluginOptions));
  }

  const listen = (candidate: number) => app.listen({ port: candidate, reusePort: false });
  if (isProduction) listen(port);
  else onAvailablePort(port, listen);
  if (app.server?.port) process.env.PORT = String(app.server.port);
  console.log(`API listening at ${app.server?.url}`);
}
