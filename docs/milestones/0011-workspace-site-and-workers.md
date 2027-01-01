# Stack after 0.2.0 — workspace, public site and Workers dashboard

Plan from `ff97131`. The [architecture review](../research/stack-monorepo.md) explains the original tradeoffs. This milestone supersedes its rollout assumptions. Stack 0.2.0 is on npm latest. All three dashboard distributions are in scope. Built-in identity, RBAC, audit storage and persistent history are deferred. Publication, registry credentials, public DNS and deployment are separate operations.

## Product boundaries

| Owner                        | Delivers                                                                                                   | Contract                                                                                                                                                                                      |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repository root              | Private Bun workspace, one lockfile, pinned Vite+, common checks and release orchestration                 | Clean install, explicit task order, no new task runner. Keep `bun run dev` pointing to the example.                                                                                           |
| `packages/stack`             | One public `@prinpo/stack` with all Blocks, CLI, Vite integration, installed guides and embedded dashboard | Keep existing imports and binary. Retain optional React peers, backend-only installs and client-rendered apps. No runtime dependency on a sibling workspace.                                  |
| `packages/workers-dashboard` | One UI and inspection API serving the embedded CLI, an npm executable and a non-root image                 | Use `@prinpo/workers-dashboard` as a working package name. Verify availability and publisher ownership before first release. One service version identifies the tested npm package and image. |
| `apps/site`                  | Private Stack app for the landing page and documentation                                                   | Public Stack APIs, shadcn with Base UI, one content source, no access to real queues. Independent build and deployment.                                                                       |
| `examples`                   | Source-linked full-stack example and isolated generated monorepo                                           | Keep both the development and external consumer perspectives.                                                                                                                                 |

The only distributable framework is Stack. Organize individual Blocks by entry point inside it. Add a private shared UI workspace only once there is demonstrated reuse across applications. A site change must never cause an npm publication.

## Execution and integration order

Four independent worktrees start from the recorded stable release. Each owner supplies local commits, a focused test report and known limits. The orchestrator owns final integration, cross-product tests and independent review on the architecture worktree. Apply the following steps in order. A successful branch test covers its own checkout only.

1. **Workspace first.** Qualify the package relocation on its own. Preserve the current internal source paths and isolate mechanical moves from behavioral changes. Update ADRs 0004 and 0014, tooling checks, example paths and repository links. Compare a packed consumer with the released baseline.
2. **Rendering next.** Bring the renderer, docs and fixtures under the relocated package. Check both source and published import resolution. Reconcile its opt-in behavior with ADRs 0003, 0009, 0019, 0030 and 0032. Keep the existing SPA fixture as a control.
3. **Site against the new renderer.** Switch the site to `workspace:*`, adopt the validated public API and remove any redundant build steps. Use the site as an acceptance test for parameterized routes, content, metadata and hydration. A passing SPA build is only an intermediate result.
4. **Dashboard across both hosts.** Bring the extraction onto the migrated layout. Align its bundling inputs with the package staging and standalone exclusions. Build the dashboard service from the same commit as the embedded client, record the embedded revision, and test the service independently of the website.
5. **Integrated qualification.** Reconcile manifests and inspect the complete dependency diff. Re-run a clean archive install and actual image builds with all member manifests. Reconcile ADR numbering, changed-test selectors, version docs and release scripts. Review generated artifacts separately from source.

The framework owner controls package paths and release machinery. The rendering owner controls the public rendering API and serving policy. The site owns content and design. The dashboard owns the observer contract and all three delivery tests. Coordinate overlapping configuration, export maps, fixtures, CI and lockfile edits during integration. Run `bun install` for intentional dependency changes, inspect the lockfile and qualify a clean frozen install at each stage. Keep a reproducible commit for each accepted stage so a later stage can be deferred independently.

## 1. Workspace and release integrity

- Move framework source, package tests, installed Markdown, generated entry points and public manifest under `packages/stack`. Retain contributor docs, policy and cross-product tests at root. Stage README, license, third-party notices and guides so installed links work without a checkout. Track generated file exclusions explicitly.
- Keep Stack's integrated library pins literal. Share common development tooling through root policy. Enforce public imports across members and reject local dependency specifiers in a published manifest. Preserve the one relative Vite preset import required for example config reload. Test an edited preset, a linked backend change and an unrelated site edit.
- Exercise CLI resolution, Doctor, initialization, upgrade checks, selective test discovery and all generators from a clean clone. Verify no generated UI, React dependency or extra listener leaks into an ordinary standalone backend. Both installed and linked CLIs must still serve the embedded dashboard.
- Select the exact published nightly for stable promotion. Run packaging and validation with that source's generator scripts, dependency pins and fixtures. Test divergent main and nightly checkouts. Publishing uses the preserved artifact and checks package identity, version, source, run and integrity. Test tooling without local dependencies or automatic installation where the workflow skips installation.
- Finalize a stable release by updating the package version and corresponding workspace lock entry only. Test concurrent unrelated changes, repeated runs, stale lock metadata and prevention of version regressions. Keep privileged jobs free of install hooks. Cut a fresh nightly after workflow changes before any stable promotion.
- Keep Stack's existing version tags and channel history. Reserve a distinct dashboard tag prefix, release history, checksums and image digest. Test that dashboard versions never influence Stack promotion or become GitHub's default latest release. Rehearse locally with fake registry and GitHub endpoints.

## 2. Static generation and search

### Rendering decision

Evaluate [TanStack Start prerendering](https://tanstack.com/start/latest/docs/framework/react/guide/static-prerendering) alongside [TanStack Router's public server and client renderers](https://tanstack.com/router/latest/docs/framework/react/guide/ssr). Both passed a small Chromium hydration probe on the pinned tools. Prefer Router's public APIs if the integrated tests hold. Full Start introduces its own server output, routing plugins and preview lifecycle. Keep one owner of each lifecycle and avoid private imports.

In the probe, externalizing the server subpath while bundling the Router root created two contexts. A route using head metadata returned 500. Keeping the Router package together in the renderer fixed the probe. Retain the failing fixture in both linked and installed coverage. Keep the temporary renderer outside the server payload and delete it on failure.

### Developer experience

- Existing apps keep their current behavior. A site opts in through Stack configuration. Use the same route tree and per-render router factory for static generation and browser hydration. Derive plain public routes, supply typed concrete parameters for dynamic paths, and support deliberate exclusions. Do not rely on crawling interactions to find pages.
- Let routes own titles, descriptions, social images and meaningful body content. Derive canonical links, social URLs and sitemap entries from one validated origin and normalized public path list. Reuse localized alternates. Make preview indexing policy explicit. Keep build-only input inventories out of the initial client bundle.
- Use ordinary Stack dev, build, preview, start, verify and standalone commands. On failure report the affected path and cause, never publish a partial success manifest. Keep builds repeatable and offline once pinned dependencies and content are present.
- Treat generated pages as documents throughout startup configuration and CSP processing. Cover both the plain Bun host and Elysia. Keep the API namespace, uploaded assets, redirects, explicit SPA fallbacks, hidden paths and genuine unknown-page 404s distinct.

The proposed public shape uses `prerender: true` in Stack configuration, a browser-safe `src/site.ts` with origin and router factory, and an optional build-only `src/prerender.ts` for concrete paths, exclusions and SPA namespaces. Use the generated route types for a nested slug such as `/docs/upgrades/0.2.0`. Keep the page list out of the browser import graph. Validate this shape with the first-party site before treating it as stable.

### Required evidence

| Scenario                  | Pass condition                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client-only application   | Existing suite, starter, file-route splitting, HMR and deployment budgets stay green without enabling generation.                                                                                                                                                                                                                                                                         |
| Static and dynamic routes | GET returns complete bodies and head metadata before JavaScript. HEAD agrees. Include a dotted nested guide slug, a direct deep link with query and fragment, a missing page, exclusions and locale alternates.                                                                                                                                                                           |
| Hydration                 | Chromium can navigate, reload, go back and interact. No duplicate head elements, hydration errors, stale page data or unintended loader replay. Exercise at least two pages with independent renderer state.                                                                                                                                                                              |
| Configuration             | Build without deployment secrets. Run the same artifact with two public runtime configurations. Check injected values and final script hashes on nested pages and aliases. Check linked and packed builds reject runtime server imports from shared routes while erased types remain valid. Scan emitted HTML, hydration state, search and sitemaps for private route or loader canaries. |
| Artifact safety           | Reject path collisions, traversal, redirects outside policy, file conflicts and failed loaders. Remove stale pages on rebuild. Test direct HTML paths, compression negotiation, API 404s and relocated standalone output without parent dependencies.                                                                                                                                     |
| Search output             | Parse sitemap XML. Every advertised URL resolves to a canonical public page. No internal routes, preview URLs, duplicates or synthetic dates. Track client size, generated document count, build time and memory on the real guides.                                                                                                                                                      |

## 3. Site and documentation

The site should answer three questions quickly. What does Stack do for my application? What code will I write? Can I maintain and deploy it?

- Borrow the product focus of [T3 Code](https://t3.codes/), the concrete engineering story of [Capy](https://capy.ai/) and the typography and inline interactions of [Cal.com](https://cal.com/). Use original copy, the Prinpo mark, a restrained palette and shadcn components on Base UI. Test visual hierarchy at phone, tablet and desktop widths, keyboard navigation, focus, contrast and reduced motion.
- Put a copyable, tested initializer and the docs entry near the main promise. Show a realistic flow from an Elysia route to a BullMQ worker using the example's `formatMessage` behavior. Label sample data, load the interactive portion on demand and keep the story useful without JavaScript. No fictional testimonials, activity feeds or performance claims.
- Publish human-readable HTML, discoverable Markdown, a small agent index, internal search and related links from the same consumer guide tree. Handle frontmatter, tables, code fences, relative and reference-style links, duplicate headings, nested README paths, upgrade warnings and fragments. Use a parser and safe rendering. Keep contributor material and private fixtures outside the index.
- Derive stable content and version labels from an integrity-verified release package. Distinguish nightly or local previews. The 0.2.0 tag points to source whose manifest still reads 0.1.4. The tested npm archive reads 0.2.0 and its 27 Markdown files match `ff97131`. Resolve a content snapshot before building and make rebuilds independent of live network lookups.
- Demonstrate maintenance with release, source, changelog and upgrade links backed by real metadata. Prefer answerable guides with prerequisites, copyable examples, troubleshooting and explicit compatibility limits. Offer `llms.txt` as agent navigation. [Google's guidance](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) gives it no special ranking role.
- Crawl every emitted guide with scripts disabled, validate links and fragments, compare document text and metadata after hydration, and test keyboard search, mobile navigation, copy controls and missing routes. Measure the landing page separately from search and demo chunks. Keep deployment origin configurable until confirmed.

## 4. Workers dashboard

### One product, three delivery paths

1. **Embedded.** Preserve `stack jobs dashboard`, dev and preview behavior including command defaults, private loopback links, registry protection, sensitive-data settings and all seven validated actions. The packaged CLI works without consumer React peers. Preserve the existing short in-tab observations.
2. **npm.** Bundle the service from the tested source so the installed executable can run outside the workspace without a sibling Stack install, automatic downloads or unreleased npm dependencies. Include attribution for bundled code. Accept an explicit queue list, database, key prefix and secret-supplied Redis configuration. Observe native producers and workers without requiring Stack in their process. Default to read-only with sensitive payloads hidden. Avoid evaluating application code or instantiating consumers.
3. **Docker.** Build from the tested service artifact, run non-root and support graceful stop, readiness and a documented private networking example. Verify the executable, assets, notices and version match the installed package. Keep image publication separate.

### Authority and data

- Keep bounded metrics, Redis reads, heartbeat interpretation and redaction in a shared observer implementation. Retain the CLI's action callbacks and executable validation locally. The frontend consumes one inferred route contract with explicit capability flags. Bundle embedded assets during packaging without a runtime cycle. Do not copy dashboard assets into deployed application standalones.
- Delegate service access to an operator-controlled proxy such as Basic auth or Cloudflare Access. Default to loopback, require explicit network binding and document how to prevent direct access around the proxy. The service must not overwrite authorization headers, capture arbitrary fragments, or accept untrusted forwarded host values. Test proxy headers, cookies, origin checks, unchanged local tokens and direct denied writes. Defer built-in accounts, RBAC, audit records, an aggregate recorder and persistent history.
- Native queues get counts, timing, jobs, events, schedules, retained activity and meaningful numeric progress. Arbitrary progress values may contain user data. Hide Stack-only actions, validators, CLI log commands and the 2099 hold interpretation when unsupported. Distinguish unavailable telemetry, unsupported discovery, zero reporting Stack workers and partial samples. A native worker can be processing jobs with no Stack heartbeats.
- Stack adds worker identity, version, service, concurrency, attempt activity and heartbeat age. Keep any optional definition metadata explicitly versioned and allowlisted. Never imply that a local registry describes all live deployments. Use stable queue identities so a reordered list cannot show a different queue's history.

Test the installed CLI, isolated npm executable and image against real native BullMQ and Stack fixtures. Include mixed fleets, non-default databases and prefixes, idle and failed queues, delayed jobs, native progress types, expired heartbeats, ACL-denied details, trimmed history, sensitive data canaries, Redis loss and shutdown. Confirm no observer writes, no registry execution in service mode, no leaked credentials and no mutation routes in the read-only service. Start with the pinned BullMQ 6.9.11 and existing Redis 7.2+ layout. Qualify additional versions separately.

## 5. Review and handoff

For each branch, inspect the diff, reproduce the key acceptance case and rerun relevant tests after fixes. Independent reviewers should exercise failure modes as well as successful builds. A regression in a prior consumer blocks integration. Track unverified behavior separately from failures.

Run the following on the combined tree from a clean checkout. Use disposable PostgreSQL and Redis. Validate the package outside the workspace without parent dependencies, inspect generated reports and build both example and dashboard images. Keep CI coverage broad until the new workspace selection rules have demonstrated parity.

```sh
bun install --frozen-lockfile
bun run initializer:check
bun run test
bun --bun vp check
bun run example:check
bun run stack build
bun run test:integration
STACK_RELEASE_SERVICES=required bun run test:smoke
bun run package:check
bun --no-env-file scripts/release/container.ts
```

Require the no-script site crawl, Chromium hydration and interaction checks, dashboard npm, proxy and image tests in CI before declaring the milestone complete. Use a Docker-capable isolated runner for service checks. Record their commands, versions, artifact hashes, browser results and known limitations with the integrated commit. Keep the existing published versions available for rollback. The milestone ends with tested local artifacts and a release recommendation. It does not publish or deploy them.

## Integrated verification on 2027-01-01

Implementation through `3864d46` is based on `ff97131`. The workspace migration landed first. The dashboard was ready before the renderer, so its independent distribution checks ran next. The renderer and site followed. Independent reviews led to checks for mismatched release packages, expired proxy sessions, missing path parameters, search-dependent redirects and accidental use of workspace guides in a stable build.

Tested locally on Linux x64 with Bun 1.5.0, Vite+ 1.12.0 and Chromium 159.0.8154.112. A fresh source archive passed frozen installation, workspace Doctor, initializer and database export checks, Vite+ checks, the full-stack example check and build, and the test suites above. After correcting path comments and license ordering, repeated tarball builds matched across directories. The installed package, integration, browser and service checks passed again.

- 940 fast tests, 414 integrations and 2 packed-consumer smoke tests passed. Required services used disposable PostgreSQL and Redis. The non-root app and database images measured 476,621,978 and 476,734,818 bytes. Migrations, HTTP and the worker passed.
- `bun run site:check` passed 9 tests per edition. Chromium with scripts disabled verified all 28 stable and 29 preview documents, all 27 and 28 corresponding Markdown sources, internal links and fragments, sitemap membership, canonical URLs, indexing policy and a missing page. With scripts enabled it verified the demo, clipboard feedback, keyboard search, history navigation, mobile guide navigation and hydration. The stable main entry was 121.80 kB gzipped. The search module loads separately. See [the rendering comparison](../research/static-generation.md).
- The [dashboard build and validation commands](../../packages/workers-dashboard/README.md#build-and-validate-version-010-locally) passed against Redis 7.2, BullMQ 6.9.11 and a Stack worker. The installed executable and image used the same archive. Tests simulated upstream proxy headers and sign-in responses. No external identity provider was configured.
- The [stable documentation fixture](../../apps/site/README.md) has an isolated lockfile outside workspace resolution. The published package and the workspace share the same name and recorded version. Bun can otherwise select workspace content or replace the development CLI.

Local artifact identities follow. The Stack tarball uses the last recorded version for local checks and contains unreleased changes. It must never be substituted for the published 0.2.0 archive.

| Artifact                        | SHA-256                                                            |
| ------------------------------- | ------------------------------------------------------------------ |
| Local Stack validation tarball  | `4cd052afec10308eec8714001f92b1b8a159b7a58711a16b81226eff1ad7b702` |
| Workers dashboard 0.1.0 tarball | `e1d2397f7825678731bbee6f66865933ed7f6d2337af736906ff5e70d56f24b4` |
| Local dashboard image ID        | `a3b3b8f5e4b2498573c48d033b3a23881d24d00986780ae334c9c6aab08fc6c3` |

Run hosted CI before merging. Cut a new nightly from the merged source and exercise the existing applications before promotion. Configure the site origin before an indexable deployment. Dashboard distribution requires separate publisher and registry verification. No package, image or site was published.
