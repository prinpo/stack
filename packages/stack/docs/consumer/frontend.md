---
title: Frontend Block
description: Configure React, file-based TanStack Router routes, browser mounting, and Stack's Vite integration.
type: reference
topics:
  - frontend
  - react
  - router
  - vite
related:
  title: Related
  links:
    - application-patterns.md
    - eden-query.md
    - env.md
    - development.md
    - production.md
---

# Frontend Block

Use `@prinpo/stack/react` for native TanStack Router APIs and Stack's browser mounting helper, `@prinpo/stack/devtools` for native router devtools, and `@prinpo/stack/vite` for the build integration. Import React APIs from `react`; React and React DOM are application-owned peers. See [application configuration](application-patterns.md) for the compatible dependency and TypeScript setup.

For public HTML, loader hydration and a sitemap, use the [static pages workflow](static-pages.md).

## Vite configuration

Keep `vite.config.ts` at the application root:

```ts
import { stack } from "@prinpo/stack/vite";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [stack({ api: true })],
});
```

`stack()` combines React tooling, file-route generation, route code splitting, React/React DOM deduplication, environment integration, and development browser logging. Add this preset once. Omit `api` for a frontend-only app; database, Query, and auth are separately selected capabilities.

This static import works in Node-based Vite+ task planning and Bun app commands. For [Portless](development.md#named-urls-with-portless), use relative browser requests and leave listener selection to Stack. With `api: true`, each full-stack app targets its own private backend. An explicit `api.target` still takes precedence. For shared UI edits, [export source from a workspace package](monorepo.md#share-a-source-package).

`StackOptions` exposes:

| Option                        | Behavior                                                                                                                                          |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api: true`                   | Resolve the development backend target from Stack's server environment; default namespace `/api`. Wildcard listen hosts connect through loopback. |
| `api: { target }`             | Proxy to an explicit backend origin, skipping managed target resolution.                                                                          |
| `api: { prefix }`             | Reserve and proxy that API namespace; the request path is forwarded unchanged. Keep server routes and production serving aligned.                 |
| `api: { routes }`             | Forward additional exact paths and namespaces to the same backend as the API prefix.                                                              |
| `api: { serverEnv }`          | Select a custom server schema directory when resolving the managed development target.                                                            |
| `importProtection.serverOnly` | Add file globs to the built-in browser import restrictions.                                                                                       |
| `router`                      | Native TanStack Router plugin configuration except `target`, which Stack fixes to React. Automatic code splitting defaults to enabled.            |
| `react`                       | Native `@vitejs/plugin-react` options.                                                                                                            |

The preset uses `src/` as Vite's root, with these defaults:

| Input or output        | Default                | Resolution                                                    |
| ---------------------- | ---------------------- | ------------------------------------------------------------- |
| HTML entry             | `src/index.html`       | Required browser entry convention.                            |
| Public assets          | `src/public/`          | Application-relative `publicDir`; `false` disables it.        |
| Routes                 | `src/routes/`          | Application-relative `router.routesDirectory`.                |
| Generated route tree   | `src/routeTree.gen.ts` | Application-relative `router.generatedRouteTree`.             |
| Router temporary files | `.tanstack/tmp`        | Application-relative `router.tmpDir`.                         |
| Vite cache             | `node_modules/.vite`   | Application-relative `cacheDir`.                              |
| Browser output         | `dist/client/`         | Application-relative `build.outDir`; cleared before building. |

Native Vite options remain available. Keep `dist/client/` for the standard Stack CLI production lifecycle; lower-level custom deployments own any alternate output layout. Environment schema discovery remains application-relative despite Vite's `src/` root. Read [environment guidance](env.md) before adding browser configuration; the preset already installs Stack's environment plugin.

## Additional backend routes

Use `api.routes` for backend endpoints outside the API prefix. For example, an authentication app can serve its login page and callbacks through the same development origin.

```ts
stack({
  api: {
    routes: ["/login", "/logout", "/authorize", "/health", "/internal/*"],
  },
});
```

The default `/api` namespace stays active. Set `api.prefix` to change it. All paths share the session's managed target, including the private port used with Portless and during backend restarts. An explicit `api.target` applies to every route.

| Rule          | Forwarded to the backend                                | Handled by Vite                     |
| ------------- | ------------------------------------------------------- | ----------------------------------- |
| `/login`      | `/login`, `/login?next=%2Fcart`                         | `/login/`, `/login/help`, `/logins` |
| `/internal/*` | `/internal`, `/internal/`, `/internal/jobs/1?full=true` | `/internals`, `/internal-tools`     |

Use literal, non-root paths starting with `/`. Only a final `/*` has wildcard meaning. Leave queries and fragments out of the rules. Requests keep their original path and query string. This is a Vite development setting. Register the corresponding routes on the [production backend](backend.md) and route them to that backend if you deploy the SPA separately.

## Browser import protection

The `stack()` preset rejects server runtime imports by default, including in frontend-only apps. Development checks modules as Vite processes them, including hot updates. A lazy route may first report an error when you visit it. Run `bun run build` to check all reachable chunks, including split route components and web workers.

Stack follows Vite resolution through aliases, linked workspace source, re-exports and literal dynamic imports. Stack checks both the requested path and the physical target of a symlink. It also checks raw imports and direct asset references such as `new URL("./file", import.meta.url)`, CSS `url(...)` and HTML `<img src="...">`. The following modules are server-only.

- Application and workspace `src/server/` trees, `src/server.ts` and files such as `billing.server.ts` or `mail.server.tsx`. Only the final suffix before the extension marks a file. A flat route such as `admin.server.status.tsx` remains valid.
- Files under `env/server/` and the server schema path selected with `api.serverEnv`.
- Generated files under `src/env-gen/` except local accessors declared by the app's public [client schema](env.md). Custom client filenames work. Use the client accessor for public settings.
- Server and tooling imports from Stack, including `/server`, `/assets`, `/readiness`, `/openapi`, `/database` and its subpaths, `/jobs` (including `/jobs/client`), server auth APIs (including `/auth/api`, `/auth/cookies` and `/auth/social-providers`), server logger APIs, `/email` and its adapters, `/forms/elysia`, `/browser-log`, `/env/server`, `/env/defaults`, `/env/vite`, `/i18n/server`, `/config` and `/vite`. Use browser exports such as `@prinpo/stack/client`, `/query`, `/env`, `/auth/client`, `/auth/react`, `/logger/client`, `/forms`, `/forms/zod` and `/forms/typebox`.
- Bun and Node built-ins imported by application code.

To protect additional directories or files, add positive file globs in the app's preset.

```ts
stack({
  api: true,
  importProtection: {
    serverOnly: ["src/engine/**", "src/importer/**", "packages/*/src/private/**"],
  },
});
```

Stack matches resolved file paths relative to the application root and the workspace root detected by Vite. In `apps/reports`, `src/engine/**` protects the app's engine and `packages/*/src/private/**` protects matching files in sibling workspace packages. You can also use an app-relative path such as `../../packages/data/src/**/*.secret.ts`. Use filesystem paths even when an import uses an alias or package name. These rules extend the defaults in development and production, including browser workers. An empty list keeps all built-in checks.

For example, a barrel that re-exports both a form schema and a server handler can produce this error even when the UI only uses the schema.

```text
Server-only import in browser code: ../server/app
Import chain: src/main.tsx -> src/shared/index.ts -> src/server/app.ts
```

Remove the runtime re-export. In `src/shared/index.ts`, export the contract as a type and keep the shared value in a module that both sides can import.

```ts
export type { App } from "../server/app";
export { profileSchema } from "./profile-schema";
```

In browser code use the inferred [Eden contract](backend.md) for API calls.

```ts
import { treaty } from "@prinpo/stack/client";

import type { App } from "./shared";

export const api = treaty<App>(window.location.origin);
```

Use whole-statement `import type` and `export type` for server contracts. With verbatim module syntax, inline type specifiers can leave a side-effect import. Keep runtime dependencies out of the entire shared module, including unused re-exports.

This check covers imports that Vite resolves in its browser graph. Native Bun servers and workers can still import shared values and browser-compatible clients. Stack does not apply a reverse ban on `*.client.*` in Bun. Files copied as public assets, arbitrary computed URLs, assets introduced by later plugin transforms, prebuilt library internals and unrelated build tools are outside this check. Keep secrets in server configuration and enforce authorization in the backend.

## Browser entry and mounting

`src/index.html` must contain `#root` for the mounting helper. Its module URL is `/main.tsx`, since Vite's root is already `src/`:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Application</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/main.tsx"></script>
  </body>
</html>
```

`src/main.tsx` connects the generated tree to the native Router:

```tsx
import { createRootAndRender, createRouter } from "@prinpo/stack/react";

import { routeTree } from "./routeTree.gen";

const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

createRootAndRender(router);
```

`createRootAndRender(router)` finds `#root`, creates the React root, and renders `RouterProvider` inside `StrictMode`. A missing element throws `Missing application root`. Use it for the standard mount; custom host integration can compose native Router and React DOM APIs directly. The module augmentation uses TanStack Router's original module name because that is where its `Register` interface is declared.

## Routes and application providers

Keep route files small. They declare navigation, loaders, and layouts; feature modules own the UI. The preset generates the route tree during development and build. Treat that tree as generated output.

A root route without Query can render `Outlet` directly. With `createApiClient`, place its provider around routed content in `src/routes/__root.tsx`:

```tsx
import { TanStackRouterDevtools } from "@prinpo/stack/devtools";
import { Outlet, createRootRoute } from "@prinpo/stack/react";

import { ApiProvider } from "../client";

export const Route = createRootRoute({ component: Layout });

function Layout() {
  return (
    <ApiProvider>
      <Outlet />
      {import.meta.env.DEV && <TanStackRouterDevtools position="bottom-right" />}
    </ApiProvider>
  );
}
```

A feature route such as `src/routes/about.tsx`:

```tsx
import { createFileRoute } from "@prinpo/stack/react";

import { About } from "../features/about/view";

export const Route = createFileRoute("/about")({ component: About });
```

Use native `Link`, route parameters, search validation, `beforeLoad`, loaders, and error boundaries through `@prinpo/stack/react`. [Eden Query](eden-query.md) explains how loaders and components share typed request options and a single Query cache. Authenticated browser navigation complements server authorization; see [auth](auth.md).

## Native APIs and limits

All TanStack Router exports are forwarded by `@prinpo/stack/react`; all TanStack Router devtools exports are forwarded by `@prinpo/stack/devtools`. Use the [TanStack Router documentation](https://tanstack.com/router/latest/docs/overview) for native router behavior and the [Vite+ guide](https://viteplus.dev/guide/) for application tooling. Stack adds the mounting helper and integration defaults above. Stack's documented lifecycle serves a client-rendered SPA; SSR is outside this scope.
