---
title: Backend and typed API client
description: Compose Elysia routes, preserve inferred Eden contracts, and select Stack's standard or lower-level server lifecycle.
type: reference
topics:
  - backend
  - elysia
  - eden
  - startup
  - shutdown
related:
  title: Related
  links:
    - application-patterns.md
    - eden-query.md
    - env.md
    - logger.md
    - auth.md
    - production.md
---

# Backend and typed API client

Use `@prinpo/stack/server` for native Elysia exports and Stack lifecycle helpers. Use `@prinpo/stack/client` for native Eden exports when a raw typed client is sufficient, or [Eden Query](eden-query.md) for typed Query integration. Browser code imports the application's server contract with `import type`.

## Route composition and the inferred contract

Keep application assembly separate from the listening entry. For example, `src/server/routes/greeting.ts` owns a small native Elysia app:

```ts
import { Elysia, t } from "@prinpo/stack/server";

export const greetingRoutes = new Elysia().get(
  "/api/hello",
  ({ query }) => ({ message: `Hello, ${query.name}!` }),
  { query: t.Object({ name: t.String({ minLength: 1 }) }) },
);
```

Compose it in `src/server/app.ts` and export the inferred type:

```ts
import { Elysia } from "@prinpo/stack/server";

import { greetingRoutes } from "./routes/greeting";

export const app = new Elysia().use(greetingRoutes);
export type App = typeof app;
```

Keep the fluent Elysia chain inferred, including route return types. A broad annotation such as `const app: Elysia = ...` loses the route contract Eden needs. Put reusable plugins and schemas in their own modules; application rules and authorization remain application-owned. For shared logging, auth, and other integrations, use one named `setupPlugin` on the root app and each route module that needs those dependencies; see [shared backend setup](application-patterns.md#shared-backend-setup). Use native Elysia `t` schemas for HTTP contracts or schema-derived validation from the [Database Block](database.md) when the input comes from a persisted model. For public forms, opt into [typed 422 responses](forms.md#declare-safe-http-failures) to keep submitted values out of validation responses.

For expected structured failures, use the logging integration's `apiError` in the route return expression so Eden sees the error branch; see [logging and typed failures](logger.md). Mount the [auth helpers](auth.md) for auth endpoints and protected routes rather than rebuilding session/cookie handling.

## OpenAPI documentation

Use `@prinpo/stack/openapi` for the native OpenAPI plugin and its types. Register it on the root application with its default paths:

```ts
import { openapi } from "@prinpo/stack/openapi";
import { Elysia } from "@prinpo/stack/server";

export const app = new Elysia().use(openapi());
```

In development, open the fullstack example's backend directly at <http://localhost:3000/openapi> for the documentation UI, or <http://localhost:3000/openapi/json> for the JSON specification. These default paths are outside Stack's `/api` development proxy. Keep `openapi()` without a custom `path`: the underlying plugin currently generates an inconsistent specification URL when the path is changed. Plugin options preserve the [native OpenAPI API](https://elysiajs.com/plugins/openapi).

## Standard startup

The standard CLI detects a backend at `src/server/index.ts`. This entry should defer importing the application:

```ts
import { startServer } from "@prinpo/stack/server";

await startServer(() => import("./app"));
```

`startServer(loadApplication, options?)` returns the listening Elysia app. The loader receives an `AsyncDisposableStack` and resolves to `{ app }`. A loader that takes no arguments still works. Stack performs these startup steps in order.

- Installs SIGINT/SIGTERM handlers, then validates Stack-owned and application environment settings before importing application modules.
- Runs managed database migrations in production before application import.
- Imports the application and awaits registered Elysia modules. In production with a client enabled, Stack prepares the SPA and injects public runtime configuration.
- Validates auth integrations and starts registered Jobs runtimes with datastore readiness before listening.
- Listens on the configured `HOST` with port sharing disabled. Production requires the configured `PORT` and fails on a conflict before managed migrations or application imports. Development and local preview try successive ports through 65535 on address conflicts.

Stack selects the port before loading your application. Read `ENV.PORT` as a number or `process.env.PORT` as a string. The startup log and `app.server.url` show the listening address.

This order lets database/auth modules use validated environment accessors at module scope. Preserve the deferred import instead of statically importing `app` into the listening entry.

`StartServerOptions` contains:

| Option                | Default and use                                                                                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `env.server`          | `env/server`; select a custom server schema directory.                                                                                                   |
| `env.client`          | `env/client`; set `false` for an explicitly backend-only host.                                                                                           |
| `assets`              | `dist/client`; built browser directory for production serving.                                                                                           |
| `apiPrefix`           | `/api`; reserved API namespace whose misses stay 404s.                                                                                                   |
| `transformIndexHtml`  | Optional async/sync HTML transformation before Stack injects public runtime configuration. Applied once at startup.                                      |
| `onHtmlReady`         | Optional sync or async hook receiving the final HTML and its inline script hashes once during startup.                                                   |
| `shutdownTimeoutMs`   | Total signal shutdown budget without a registered Jobs runtime. Defaults to `30000` milliseconds.                                                        |
| `onStop(status, app)` | Receives the acquired Elysia app on signal shutdown or on a subsequent startup failure. Stop the app if listening and close application-owned resources. |

For direct backend-only use:

```ts
await startServer(() => import("./app"), { env: { client: false } });
```

An installed Stack CLI also selects backend-only serving from detected capabilities. Lower-level callers should select `client: false` explicitly if they have no browser build.

## Browser assets and Content Security Policy

Both HTTP hosts serve GET and HEAD requests from the built client directory. The reserved API namespace, missing file paths, symlinks and hidden paths such as `.vite/stack.json` stay outside the SPA fallback. Regular files under `.well-known` remain available. Extensionless browser navigation with `Accept: text/html` uses the prepared shell.

- Stack serves the shell at `/`, `/index.html` and SPA navigation paths. Transformed or runtime-configured HTML uses `Cache-Control: no-store`. The original file stays unchanged.
- `stack build` writes Vite's output manifest at `dist/client/.vite/stack.json`. Only listed files with Vite's default eight-character fingerprint suffix get `public, max-age=31536000, immutable`. Public files and other assets use `no-cache` to revalidate. Keep the manifest when deploying. Without it, all assets revalidate.
- After the build post hook, Stack generates Brotli and gzip sidecars for compressible files such as scripts, stylesheets, text, SVG and JSON when the result is smaller. Deploy the sidecars beside their originals. Both hosts negotiate `Accept-Encoding`, prefer Brotli on a tie, and send `Vary: Accept-Encoding` for files with variants.
- Conditional GET and HEAD support `If-None-Match` and `If-Modified-Since`. A 304 retains the selected representation's ETag, Last-Modified, cache policy and Vary metadata. Single byte ranges use the uncompressed file when the client allows it.

Use `onHtmlReady` to configure the application's CSP middleware. The hook runs after `transformIndexHtml` and runtime environment injection, before `startServer` listens. It receives the final `html` string and unique, already quoted SHA-256 sources for nonempty inline scripts in document order. External scripts and inline event attributes are excluded. Your application chooses the policy and sets the response header.

```ts
import { startServer } from "@prinpo/stack/server";

await startServer(() => import("./app"), {
  async onHtmlReady({ inlineScriptHashes }) {
    const { configureScriptSources } = await import("./security");
    configureScriptSources(["'self'", ...inlineScriptHashes]);
  },
});
```

Here `configureScriptSources` belongs to the application's security middleware. Avoid changing script content after this hook because the policy must match the bytes the browser processes.

## Shutdown and resource ownership

Register each application-owned resource as soon as the loader acquires it. This example assumes `./database` exports the client used by `./app`.

```ts
import { startServer } from "@prinpo/stack/server";

await startServer(
  async (resources) => {
    const { client } = await import("./database");
    resources.defer(() => client.close());
    return import("./app");
  },
  { shutdownTimeoutMs: 15_000 },
);
```

On SIGINT or SIGTERM, Stack stops accepting HTTP requests, drains admitted requests, closes this app's Jobs producer, stops Elysia and awaits registered cleanup in reverse order. Repeated signals share one cleanup. A failing step is logged and later cleanup still runs within the remaining budget. Normal signal exit codes are 130 and 143 respectively. Cleanup failure sets status 1. Worker replicas handle termination independently.

If the loader throws, Stack releases already registered resources. If a later startup step fails, Stack also closes Jobs and calls any `onStop(1, app)` override before disposing resources. The original startup error reaches the caller even if cleanup fails or times out.

An existing `onStop(status, app)` override still replaces the default Elysia stop step. Call `if (app.server) await app.stop()` inside it. Stack awaits the override before disposing loader resources. Register each resource with one owner to avoid double cleanup. Calling `app.stop()` directly invokes native Elysia stop hooks, which initiate loader disposal but do not await async hooks.

A signal during startup allows up to 32,500 ms for application acquisition or interrupted migration cleanup. After acquisition, Stack waits for running initialization hooks to finish and cancels pending Jobs startup. It exits after cleanup without returning a stopped application to the entry point.

One deadline after acquisition covers remaining initialization, request draining and cleanup. Without Jobs, set `shutdownTimeoutMs` to an integer from `0` to `2147483647`. Zero schedules immediate termination. With a registered Jobs producer, Stack uses the [Jobs grace period](jobs.md#standalone-runtime-and-shutdown) plus 2,500 ms, even if you pass a shorter HTTP timeout.

When the signal budget expires, Stack reports the stalled phase on stderr and forces exit with the signal status or status 1 if cleanup has already failed. A stuck request or disposer can exhaust the deadline before later steps run. Give your supervisor enough time to let Stack finish and configure it to handle code that blocks the event loop.

## Raw typed Eden client

For code that needs native requests without a Query cache:

```ts
import { treaty } from "@prinpo/stack/client";

import type { App } from "./server/app";

const api = treaty<App>(window.location.origin);
const result = await api.api.hello.get({ query: { name: "Stack" } });
if (result.error) {
  console.error(result.error.status, result.error.value);
} else {
  console.info(result.data.message);
}
```

The first `api` is the client variable and the second is the literal `/api` route segment. Native Treaty retains all segments. The Query factory's optional `prefix` shortens client access while preserving URLs and keys. Use same-origin URLs by default; a separate deployment needs an explicit backend origin and application-owned cross-origin/cookie configuration. Read [native Treaty documentation](https://elysiajs.com/eden/treaty/overview) for request options, headers, responses, and non-Query usage.

## Lower-level serving helpers

Prefer `startServer` with the standard CLI for the integrated lifecycle. Other exported helpers support deliberately custom hosts:

| Helper                                                                                           | Contract                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `serveApp(app, { isProduction, port?, assets?, apiPrefix?, transformIndexHtml?, onHtmlReady? })` | Uses the given port (default 3000). Production serves the built SPA and fails on a busy port. Development skips busy ports. Updates `process.env.PORT` after binding.                        |
| `startFrontend({ onHtmlReady }?)`                                                                | Starts Stack's built frontend-only Bun server from `dist/client`, resolves startup public configuration, and returns the Bun server. The CLI selects this for frontend-only production apps. |
| `listenLoopback({ port, fetch, maxRequestBodySize? })`                                           | Starts a local Bun HTTP server on `127.0.0.1`, skipping busy ports. Use `0` for OS assignment. Returns the server and leaves application `HOST` and `PORT` untouched.                        |
| `ServeAppOptions`                                                                                | Public type for `assets`, `apiPrefix`, `transformIndexHtml` and `onHtmlReady`. The `serveApp` call additionally requires `isProduction` and accepts `port`.                                  |

`serveApp` is intentionally lower-level: the caller owns environment loading, migrations, auth validation, runtime configuration injection, and shutdown. `startFrontend` performs its own production startup configuration and managed database migration when enabled; it serves GET/HEAD, public files, and SPA navigation while preserving API and missing-asset 404s. See [production lifecycle](production.md) for build artifacts and deployment requirements.

All other exports from `@prinpo/stack/server` preserve Elysia's native APIs, including the default Elysia export. Consult [Elysia routing](https://elysiajs.com/essential/route) for native request/lifecycle behavior.
