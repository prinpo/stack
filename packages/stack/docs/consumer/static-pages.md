---
title: Static pages and SEO
description: Generate public HTML and a sitemap from Stack Router routes, hydrate loader data and control SPA fallback.
type: workflow
topics: [frontend, router, static-generation, seo]
related:
  title: Related
  links: [frontend.md, production.md, env.md, i18n.md]
---

# Static pages and SEO

Use static generation for public content that can render at build time. The default [frontend](frontend.md) stays an SPA. Opting in makes unknown document URLs return HTTP 404 in production. `stack dev` keeps Vite's normal client rendering and hot updates. Exercise generated HTML with `stack build` and `stack preview`.

## Enable generation

Start with the [standard Vite preset](frontend.md#vite-configuration) and React peers. Set this in the application's `stack.config.ts`.

```ts
import { defineConfig } from "@prinpo/stack/config";

export default defineConfig({ prerender: true });
```

## Browser shell

Keep Vite's entry at `src/index.html`. Use a single empty root, a real head and root-relative URLs. Route metadata belongs to the Router. Leave the shell free of title, description, canonical and social tags.

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/main.tsx"></script>
  </body>
</html>
```

## Router factory

In `src/site.ts`, return a new router and fresh request-specific context on every call. Use a public HTTP(S) origin without a trailing slash. This value is compiled into both the generated HTML and the browser. A different public origin requires a rebuild.

```ts
import { createRouter } from "@prinpo/stack/react";
import { defineStaticSite } from "@prinpo/stack/static";

import { routeTree } from "./routeTree.gen";

export function getRouter() {
  return createRouter({ routeTree });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}

export default defineStaticSite({ origin: "https://docs.example.org", getRouter });
```

## Mount the site

Use `src/main.tsx` for browser-only setup and global CSS. Stack hydrates generated documents through RouterClient. Development and SPA paths use the ordinary React mount.

```tsx
import { mountStaticSite } from "@prinpo/stack/static";

import site from "./site";

mountStaticSite(site);
```

## Root route

Keep the Router head and hydration scripts in `src/routes/__root.tsx`. React hoists the metadata into the document head. Vite owns the HTML shell.

```tsx
import { createRootRoute, HeadContent, Outlet, Scripts } from "@prinpo/stack/react";

export const Route = createRootRoute({
  component: () => (
    <>
      <HeadContent />
      <Outlet />
      <Scripts />
    </>
  ),
});
```

## Home page

Add `src/routes/index.tsx`. Each generated page needs one title and description. Use the native route `head` API directly or use `pageHead` for Open Graph and Twitter card defaults. Provide an absolute public image URL when available. Stack supplies the canonical link and `og:url` for the current pathname, including on client navigation.

```tsx
import { createFileRoute, Link } from "@prinpo/stack/react";
import { pageHead } from "@prinpo/stack/static";

export const Route = createFileRoute("/")({
  head: () => pageHead({ title: "Guides", description: "Release and upgrade guides" }),
  component: () => (
    <main>
      <h1>Guides</h1>
      <Link to="/docs/$" params={{ _splat: "upgrades/0.2.0" }}>
        Upgrade guide
      </Link>
    </main>
  ),
});
```

## Parameterized route

Use the ordinary loader in `src/routes/docs.$.tsx`. Router serializes public loader data for hydration. Code and data must also work during later browser navigation.

```tsx
import { createFileRoute, Link } from "@prinpo/stack/react";
import { pageHead } from "@prinpo/stack/static";

export const Route = createFileRoute("/docs/$")({
  loader: ({ params }) => ({ title: "Guide to " + params._splat }),
  head: ({ loaderData }) =>
    pageHead({
      title: loaderData!.title,
      description: "Read the upgrade instructions",
      image: "https://docs.example.org/cover.png",
    }),
  component: Guide,
});

function Guide() {
  const guide = Route.useLoaderData();
  return (
    <main>
      <h1>{guide.title}</h1>
      <Link to="/">Home</Link>
    </main>
  );
}
```

## Page inventory

Stack discovers ordinary paths from the router, including index routes. A generated `/` is required. Add the optional build-only `src/prerender.ts` to enumerate dynamic paths or narrow discovery. Type it against the actual router. Importing the inventory from browser code would ship its data to clients.

```ts
import type { StaticPages } from "@prinpo/stack/static";

import type site from "./site";

export default {
  paths: [{ to: "/docs/$", params: { _splat: "upgrades/0.2.0" } }],
} satisfies StaticPages<typeof site>;
```

- `paths` names a registered parameterized route and its string params. Use slashes only in `_splat`. The output must match the specified route exactly. Supply concrete paths for each language when using locale parameters.
- `exclude` lists exact route templates to omit, for example `["/login"]`. Exclusion controls the build and sitemap. It provides no access control. Browser routes and their dependencies are still public.
- `spa: ["/app"]` reserves `/app` and descendants for client-only navigation with an HTML Accept header. Missing assets and API paths still return 404. Keep private data behind authenticated APIs. The default is no fallback.
- `alternates: [{ en: "/en", pl: "/pl", "x-default": "/en" }]` uses the [localized sitemap](i18n.md) convention. Group only generated paths, including a prefix for the default language. Other pages get plain sitemap entries. Use explicit locale routes and deterministic dictionaries. Browser language detection and URL rewrites are outside static generation.
- Use root-relative, case-distinctive ASCII segments with letters, digits, underscores, hyphens, tildes and internal dots. Avoid aliases, encodings, hidden files, HTML or compression suffixes, reserved device names, `/api`, `/assets`, `/sitemap.xml` and collisions with public files. Keep backend namespaces separate.

## Rendering limits

Everything returned by loaders, route context and metadata can become public. Use trusted build inputs only. The renderer runs application code with browser import protection, no dotenv loading and no inherited deployment credentials. This is not a sandbox. Keep shared modules free of side effects, secrets, request headers, cookies, browser globals, current time and randomness. Await loader data. Construct request-local caches in `getRouter`. Route modules are shared between pages.

Use direct public static `ENV.KEY` reads for build inputs. Read public dynamic values only after hydration, for example in an event handler or effect. Stack injects these [values at startup](env.md) on each generated document and the optional SPA shell. Keep routes that depend on runtime values or search parameters in an SPA namespace. Search validators, loader dependencies, response headers, selective SSR, custom base paths and rewrites are unsupported for generated pages. Tracking queries can accompany a request but must leave its initial markup unchanged.

## Check and deploy

Run `stack doctor` to check the source layout. `stack build --json` reports pages, redirects and SPA prefixes under `prerender`. The build preserves split JavaScript and combines CSS so lazy routes have styles before hydration. It uses a fixed `Date.now()` in the isolated renderer for reproducible Router timestamps, defaulting to Unix epoch or `SOURCE_DATE_EPOCH` in seconds.

Deploy with [Stack startup](production.md). Keep all of `dist/client`, including `.vite/stack-pages.json`. Pages use `index.html` in each directory. The sitemap is at `/sitemap.xml`. Both HTTP hosts prepare all page HTML once in memory. An `onHtmlReady` callback receives each generated `path` and its final inline script hashes, plus the shell without a path if configured. Budget startup memory accordingly. Keep each page's CSP hashes available for that URL.

GET and HEAD serve clean paths. Trailing slashes and explicit index aliases redirect with 308 and preserve queries. A route may throw a Router redirect to another generated pathname. External targets, chains, loops and root redirects fail the build. Redirects and excluded paths stay out of the sitemap. Other unsuccessful renders fail the build.

For a relocatable artifact run `stack build --standalone` and `stack verify --standalone --smoke --path /docs/upgrades/0.2.0`. Verify checks generated files and sitemap checksums offline. The smoke flag starts a disposable deployment. A generic file host would need to implement routing, caching, redirects and any environment injection separately.
