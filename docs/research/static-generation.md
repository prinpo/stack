# TanStack rendering options for Stack

Investigated on 2027-01-01 from Stack `ff97131`. The two Bun builds below both rendered real pages. The deciding constraint was retaining the Stack entry points, browser import rules, environment timing and serving policy. [ADR 0036](../adr/0036-generate-static-pages-with-router.md) records the choice.

## Official APIs and installed surface

[TanStack Start static prerendering](https://tanstack.com/start/latest/docs/framework/react/guide/static-prerendering) provides automatic static path discovery, concrete pages, optional crawling, redirect handling and output naming through the Start bundler plugin. [Selective SSR](https://tanstack.com/start/latest/docs/framework/react/guide/selective-ssr) also permits data-only and client rendering. Those modes cannot guarantee a complete static document.

[Router SSR](https://tanstack.com/router/latest/docs/guide/ssr) documents the standalone request handler, fresh router factory and client hydration. [Head management](https://tanstack.com/router/latest/docs/guide/document-head-management) explains route metadata, deduplication and body scripts. Checked the installed export maps and declarations in React Router 1.172.1 and Router Core 1.173.1. The public React Router subpaths are `/ssr/server` and `/ssr/client`. The former also exports Core's `getSsrStatus` and `renderSsrHtmlResponse`. No source-file imports or custom match serialization are needed.

The handler installs server history, loads once, returns redirects directly, dehydrates matched data and owns cleanup. The render callback receives the loaded router. [React's static prerender](https://react.dev/reference/react-dom/static/prerender) waits for suspended content, unlike synchronous string rendering. Stack uses it inside Router's HTML response helper with an abort signal. React errors, postponed work and browser bailouts fail the build.

## Two-route build probe

Linux x64, Bun 1.5.0, Vite+ 1.12.0 with Vite core 8.4.5000, React and React DOM 19.3.1, Vite React plugin 6.4.0, same pinned Router versions on both sides. One disposable Start project and one linked Stack consumer used `/` and `/post/$id`. The second route's async loader returned `params.id`. The component rendered that string in an h1, with a matching title and a native description. Both emitted `/post/one/index.html` containing the literal heading, title, description and hydration scripts. Each emitted two additional split JavaScript files of 122 and 109 bytes.

| Measurement                                  | Start 1.170.3 | Stack with Router |
| -------------------------------------------- | ------------: | ----------------: |
| Main browser JS bytes                        |       345,567 |           304,384 |
| Post document bytes                          |         1,252 |             1,019 |
| Post HTML identical in two successive builds |            No |               Yes |

These are fixture observations from `wc -c` and `sha256sum`, before compression. They are not general performance estimates. Start included module preloads and a client manifest. Stack retained the Vite shell, canonical link and Open Graph URL. Router transports match update timestamps. The default Start output included wall-clock values. The isolated Stack render process fixes `Date.now()` to the source date epoch or zero, so it never edits serialized scripts. The two Stack post hashes began `34c32f4603ef`. The two Start hashes began `55b611071334` and `d704b66366fd`.

To reproduce the Start arm, install the versions above with `@tanstack/react-start@1.170.3` in a temporary project. Use a standard `src/router.ts` exporting `getRouter`, a root document with `HeadContent`, `Outlet` and `Scripts`, and the two file routes. Run `bun --bun vp build` twice with this configuration.

```ts
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";

export default {
  plugins: [
    tanstackStart({
      prerender: { enabled: true, crawlLinks: false },
      pages: [{ path: "/post/one" }],
    }),
    react(),
  ],
};
```

Start produced both `dist/client` and `dist/server/server.js` with its own server chunks and generated manifest. Stack already owns `dist/server` for Bun HTTP, workers and operator commands. Integrating Start would introduce another build and entry contract for the small subset needed here. Start remains a viable choice for an application deliberately adopting that lifecycle.

For the Router arm, use the [documented fixture](../../packages/stack/docs/consumer/static-pages.md) with those two route bodies, the bare `https://site.test` origin and `paths: [{ to: "/post/$id", params: { id: "one" } }]`. Run `stack build` twice. The second Vite invocation uses `--ssr` with shared renderer and site inputs in a disposable directory. Bundling dependencies together avoids separate Router contexts in linked and installed consumers. External React peers preserve one dispatcher. The browser build still splits route components. Static mode combines CSS to cover late-loaded components at first paint.

## Failure probes and regression coverage

- The synchronous string handler successfully rendered ordinary loaded routes and returned HTTP 404 for an unknown URL. Its documented Suspense fallback behavior makes it insufficient for complete pages. The integrated path waits for React's static prelude and rejects unsuccessful Router results.
- Including an explicit head sibling only in the server React tree caused a real Chromium `useId` mismatch. The DOM held `_R_1je_` while the hydrated hook produced `_R_cr_`. Using one body child lets React create the head for hoisted tags without changing the component's ID path. The browser test checks equality and navigates away and back without reloading the document.
- The Vite SSR graph needs its own import checks. The ordinary client build never imports the path inventory. The regression fixture imports a server-only file exclusively there and expects rejection. The renderer runs with no inherited application environment. Attempting to render a public dynamic Varlock setting produced an error, while a public static setting rendered and an effect could read a startup-injected value.
- Raw nested index serving bypassed the prepared shell. The shared HTTP handler now reserves generated documents, checks their hashes and prepares them before listening. The fixture checks CSP hashes, aliases, compression sidecars, API boundaries, query preservation, independent locale requests, redirects and unknown documents.
- [Path tests](../../packages/stack/tests/static-paths.test.ts) exercise concrete typed destinations, splats, dotted versions, collisions and malformed paths. [Integration tests](../../packages/stack/tests/static-generation.test.ts) build the [documented app](../../scripts/release/static.ts), repeat builds, remove paths and exercise preview, start, Elysia and relocated standalone verification. The [packed smoke](../../scripts/release/package.ts) compiles and type-checks the same docs against an installed tarball.

Run `bun --bun vp test run packages/stack/tests/static-paths.test.ts packages/stack/tests/static-generation.test.ts tests/package-release.test.ts`. The optional Playwright test ran against Chromium 159.0.8154.112. Set `CHROMIUM_PATH` when the browser is outside `/usr/bin/chromium`. No browser or Playwright package is used by production generation.
