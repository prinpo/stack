import { staticPlugin } from "@elysiajs/static";
import { type AnyElysia, Elysia, NotFoundError } from "elysia";
import { readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";

import { escapeRegExp, apiPrefix as normalizeApiPrefix } from "./api-prefix";
import { onAvailablePort } from "./ports";
import { createSpaHandler } from "./spa";
import { assertStartupAllowed } from "./startup-guard";

export interface ServeAppPluginsOptions {
  /** Browser build directory, relative to the server's working directory. */
  assets?: string;
  /** Reserved API namespace. Unknown API paths never return the app shell. */
  apiPrefix?: string;
  /** Prepare the HTML shell once at startup; assets on disk remain unchanged. */
  transformIndexHtml?: (html: string) => string | Promise<string>;
}

/** Serve a built SPA on the same origin as an ordinary Elysia application. */
async function serveAppPlugin({
  assets = "dist/client",
  apiPrefix = "/api",
  transformIndexHtml,
}: ServeAppPluginsOptions = {}) {
  const prefix = normalizeApiPrefix(apiPrefix);
  const directory = resolve(assets);
  const original = await readFile(resolve(directory, "index.html"), "utf8");
  const shell = transformIndexHtml ? await transformIndexHtml(original) : original;
  const serveShell = createSpaHandler(shell, {
    apiPrefix: prefix,
    cacheControl: transformIndexHtml ? "no-store" : "no-cache",
  });
  return new Elysia({ name: "prinpo:serve-app", seed: [directory, prefix] })
    .use(
      await staticPlugin({
        assets: directory,
        prefix: "",
        alwaysStatic: true,
        // The pinned static plugin skips registration entirely when this limit is exceeded.
        staticLimit: Number.POSITIVE_INFINITY,
        ignorePatterns: [
          ".DS_Store",
          ".git",
          ".env",
          // The static plugin matches asset-relative paths with a leading separator.
          new RegExp(`^${escapeRegExp(join(sep, "index.html"))}$`),
          new RegExp(`^${escapeRegExp(join(sep, prefix))}(?:[/\\\\]|$)`),
        ],
        maxAge: 0,
        directive: "no-cache",
      }),
    )
    .all("/*", ({ request, path }) => {
      const response = serveShell(request, path);
      if (!response) throw new NotFoundError();
      return response;
    });
}

export { serveAppPlugin };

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
