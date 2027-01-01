# Stack site

Install the frozen workspace at the repository root, then run `bun run dev` in this directory. The private site uses the linked Stack CLI, shadcn components on Base UI and local fonts. The example uses synthetic input and runs in the browser.

## Content and editions

The default preview reads [workspace guides](../../packages/stack/docs/consumer/README.md) and emits `noindex` on every page. Run `bun run build` and `bun run stack preview` to test generated HTML. Set `SITE_ORIGIN` to an HTTP(S) origin without a trailing slash. Local builds default to the development origin for canonicals and use relative agent links.

Stable builds require the public origin and the exact published package. From this directory, replace the example origin before deployment.

```sh
(cd release && bun install --frozen-lockfile --ignore-scripts --omit peer)
SITE_EDITION=stable SITE_ORIGIN=https://stack.example.org bun run build
```

The [release fixture](release/package.json) installs independently to prevent Bun from substituting the linked workspace package or replacing its CLI. Its lockfile pins the registry tarball. The compiler checks the package version and the SHA-256 digest of sorted Markdown paths and contents. Builds read local files only. When updating the stable edition, update the exact fixture version and lockfile, check the installed guides and demo links against that release, and record the result of `digest(readSources("stable").sources)` with the version in [the compiler](scripts/content.ts).

## Generation and verification

Vite generates individual article modules, the lazy search index, public Markdown files and `llms.txt`. Run `bun run content` to refresh them directly. Add non-versioned guides to the compiler navigation. Missing guides, broken links and invalid fragments fail generation.

Stack discovers the home and docs index from [the router](src/site.ts). The [build inventory](src/prerender.ts) supplies guide splats. Reader paths use hyphens in version numbers for consistency with development servers. For example, `/docs/upgrades/0-2-0` links to `/docs/upgrades/0.2.0.md`. The [static pages guide](../../packages/stack/docs/consumer/static-pages.md) documents the rendering and serving contract.

From the root, run `bun run site:check` with Chromium available at `/usr/bin/chromium` or `CHROMIUM_PATH`. This installs the isolated release fixture, tests and builds both editions, starts each through Stack, crawls HTML without JavaScript and checks hydration and interaction. For focused edits use `bun run test` and `bun run check` in this directory after installing the fixture.
