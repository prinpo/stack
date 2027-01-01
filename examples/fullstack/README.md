# Full-stack foundation

A runnable environment sandbox using Stack's public entry points. The landing page displays public static and dynamic browser configuration and fetches four server demo values on demand. The `/queries` route retains the Query, mutation, and pagination examples; `/about` explains the wiring.

## Run

Docker Compose supplies the example's Redis service. `stack dev` starts it, waits for its healthcheck, and stops it after the app exits; its data volume is preserved. Production needs an application-provided datastore through `JOBS_REDIS_URL`.

From the repository root:

```sh
bun install --frozen-lockfile
bun run stack dev
```

Open <http://localhost:5173>. For the [Jobs dashboard](../../packages/stack/docs/consumer/jobs-dashboard.md), open the full private link printed under `[dashboard]`. The example enables it in `stack.config.ts` for dev and preview. It starts on port 7085 or the next available port. **Dev allows job changes and shows sensitive payloads.** Preview starts read-only with payloads hidden.

This example is a private Bun workspace. Its `workspace:*` dependency links to [`@prinpo/stack`](../../packages/stack/), whose public exports point into `packages/stack/src/`. Both application and Stack imports resolve to live TypeScript source through the same public `@prinpo/stack/...` paths. No library build or artifact setup is needed.

Vite+ is installed locally; a global `vp` installation is optional. Prefer `bun --bun vp` for direct tooling commands. The root install uses Bun's hoisted linker. Keep shared tooling versions aligned with the root manifest so dependencies stay in the root `node_modules`; Vite's cache also lives there.

From this directory, use `bun run stack dev` to run the frontend, HTTP server, and worker, or `bun run stack doctor` to inspect the application. Bun links the package's `stack` executable during workspace installation. `bun run check` formats, lints, and typechecks the application after dependencies are installed. The generated route tree is committed so checking also works before the first dev-server run.

Vite updates browser-used Stack modules through HMR or a page reload. The example’s Vite config imports the preset by relative path so Vite’s default config bundler watches the preset and its helpers and restarts on edits. Installed applications should import `@prinpo/stack/vite`. Stack watches `src/server/` and shared source imported by the HTTP server or worker. It drains both processes before restarting them. Vite handles edits to browser-only files. Restart the session after editing source-linked Stack worker code outside the application. Reload the page manually when you want to fetch updated backend responses. Unused blocks do not need to trigger updates.

The notebook POST endpoint demonstrates optional Zod validation in `src/server/validation/notebooks.ts`: `createInsertSchema` comes from `@prinpo/stack/database/zod`, derives the table shape, trims/bounds the name, and picks only the caller-owned name field. The notes endpoint uses Elysia TypeBox schemas. Both routes use `formBody` to return field paths and codes on HTTP 422. Submit a notebook name containing only spaces to see the translated error.

On `/queries`, submit a message to run the same Zod schema in the browser, API and worker. The [form](../../packages/stack/docs/consumer/forms.md) shares `src/validation/messages.ts` with the server. It imports Zod from `@prinpo/stack/forms/zod` because [browser import protection](../../packages/stack/docs/consumer/frontend.md#browser-import-protection) rejects imports from the Jobs runtime.

OpenAPI documentation is available directly from the backend at <http://localhost:3000/openapi>, with the JSON specification at <http://localhost:3000/openapi/json>. The root application registers `openapi()` from `@prinpo/stack/openapi` without a custom path because of an upstream specification URL issue. These routes are outside the Vite development proxy's `/api` prefix.

## Preview the built example

Stop `stack dev`, then run these commands from this directory:

```sh
bun run stack build
bun run stack preview
```

Open <http://localhost:3000> for the app and <http://localhost:8025> for the Mailpit inbox. Preview starts Redis and Mailpit from `docker-compose.preview.yml`. Bun runs the built HTTP server, migrates `preview.sqlite`, then starts the built jobs worker locally. Only the dependencies run in Docker. Ctrl+C stops the session and preserves the local data.

Preview defaults to the development Varlock profile with production runtime behavior. To try the example’s separate preview profile with the same build, stop the session and run `bun run stack preview --env preview`. The environment sandbox shows which dynamic values the profile supplied.

## Application layout

Keep root configuration small and put application code in `src/`. Stack requires `src/index.html` and generates Varlock modules only inside `src/env-gen/`. The HTML script uses `/main.tsx` because Vite serves `src/` as its root. Schemas remain in root `env/` and Drizzle manages root `migrations/`.

```text
fullstack/
├── env/                         # Client/server schemas and values
├── migrations/                  # Drizzle-managed history
├── bunfig.toml
├── drizzle.config.ts
├── package.json
├── vite.config.ts
└── src/
    ├── index.html
    ├── env-gen/                 # Generated typed environment access
    ├── routes/                  # Browser file-based routes
    ├── client.ts
    ├── main.tsx
    ├── routeTree.gen.ts
    ├── style.css
    ├── validation/messages.ts   # Browser, API and worker input schemas
    └── server/
        ├── app.ts              # Compose plugins and route apps
        ├── index.ts            # Startup and shutdown
        ├── email.ts            # Local SMTP and export notifications
        ├── worker.ts           # Jobs worker entry
        ├── jobs/               # Queue registry, context and handlers
        ├── database/           # Client, tables, and relations
        ├── plugins/            # setupPlugin composes shared integrations
        ├── routes/             # Elysia route apps by concern
        └── validation/         # Request schemas by concern
```

The server directories are an example pattern to build on. Keep startup in `index.ts` and composition in `app.ts`; add endpoints, plugins, and validators in their respective directories as the application grows. Validation imports table definitions without initializing the database client. Stack does not enforce these server folders.

`src/server/plugins/setup.ts` exports one named `setupPlugin` composing logging, auth, and jobs. The root app and each route module call `.use(setupPlugin)` before declaring handlers, making their shared context and macros available with a single import. Add shared integrations there; keep endpoint authorization on individual routes. See [shared backend setup](../../packages/stack/docs/consumer/application-patterns.md#shared-backend-setup) for dependency direction and lifecycle conventions.

## Follow the connection

The landing page also reads and saves persistent SQLite notes. Root `drizzle.config.ts` uses `defineConfig` from `@prinpo/stack/database` to fix the migration directory and enable the Database Block with Bun SQL SQLite and committed `migrations/`. DATABASE_URL defaults to the ignored local `example.sqlite`; override it through the server environment. On the development profile, `bun run stack dev` applies pending migrations before launching the app. After schema changes, generate and review the migration, then restart development or run `bun run stack db migrate` from the repository root. Production build packages the config/history and startup always migrates before importing the app.

The database module exports its native client/Drizzle instance and loads a separate relations module. Notebooks have many notes; notes optionally belong to one notebook. API queries load nested relations in both directions, and the landing page creates notebooks, assigns notes, and displays the related results. Existing notes remain unfiled through the additive migration. The server entry registers `onStop` with `startServer` to stop Elysia and close the client; Stack handles signals, red shutdown logging, and exit status. Notes survive restarts. No global cache, universal driver wrapper, or PostgreSQL service is needed. See the [database guide](../../packages/stack/docs/consumer/database.md) for PostgreSQL/Bun SQL setup and limitations.

| File                   | Responsibility                                                                                        |
| ---------------------- | ----------------------------------------------------------------------------------------------------- |
| `vite.config.ts`       | One preset connects React, routing, env delivery, and proxying using backend connection settings.     |
| `src/server/app.ts`    | Composes route modules and plugins and exports the inferred application type.                         |
| `src/server/index.ts`  | Initializes configuration before importing the app, then starts the backend and production serving.   |
| `src/client.ts`        | Creates the scoped API clients, Query cache, and Query provider.                                      |
| `src/main.tsx`         | Creates the native router, registers its type, and mounts React with configuration already available. |
| `env/`                 | Client/server schemas with values alongside each schema.                                              |
| `src/routes/`          | Defines routes, the Query provider, query prefetching, mutation form, pagination, and devtools.       |
| `src/routeTree.gen.ts` | Managed by the Router generator.                                                                      |

On `/queries`, the browser sends `/api/hello`, `/api/echo`, and `/api/messages` requests to its own origin. Vite forwards those paths unchanged to Elysia. The connector throws Eden's error envelope for Query to handle while native Treaty remains available as `api`. The **Refresh greeting** button invalidates the generated query key; **Send message** runs a mutation; **Load more** requests the next cursor page. All six messages are loaded after two additional pages.

`createApiClient<App>(origin, { prefix: "/api" })` creates the clients, cache, and ApiProvider in one call. Components and loaders import the same singleton clients. ApiProvider supplies QueryClientProvider around the root route so the existing Router renderer remains reusable without Query. The loader and component share `greetingOptions` in a separate module so the loader can fetch the greeting while the page and its validation code load. With `staleTime: Infinity`, mounting the page reuses the result and **Refresh greeting** can still invalidate it. Routes are accessed as `eden.hello.get`, while requests and cache keys retain the `/api` prefix. See the [connector guide](../../packages/stack/docs/consumer/eden-query.md) and [upstream attribution](../../packages/stack/src/eden-query/README.md).

To use another layout, set `router.routesDirectory` and `router.generatedRouteTree` in the preset. To use another API namespace, change the Elysia routes, `api.prefix` in the preset, and `apiPrefix` in the serving plugin together. Keep the Eden base URL at the origin.

For a frontend-only application, omit the server files, API client, and `api` preset option. A backend-only application can use the server and Eden entry points with Bun alone.

## Background jobs

`src/server/jobs/queues/utilities/format-message.ts` defines a schema-backed job with a typed result and `formatting` progress phase. `jobs/queues/utilities/index.ts` defines queue policy and reads concurrency from Varlock. `jobs/index.ts` exports the shared registry. Shared `setupPlugin` registers jobs with the app-owned `JOBS_REDIS_URL` and the environment-specific prefix `stack-example:<environment>`. HTTP starts after Redis readiness succeeds.

Try an enqueue-and-wait task through the backend:

```sh
curl http://localhost:5173/api/jobs/format \
  -H 'content-type: application/json' \
  -d '{"text":" hello jobs "}'
```

It returns `{"text":"HELLO JOBS","length":10}`. POST the same body to `/api/jobs/format/queued` to receive a job ID, then GET `/api/jobs/format/<id>` to inspect validated input, progress, state, and result. The backend uses typed `jobs.utilities.run.formatMessage`, `add.formatMessage`, and `inspect.formatMessage` through the route context.

### Inspect jobs with Stack

Open the `[dashboard]` link from `bun run stack dev` and select **utilities**. Paste the queued job ID into the search field and choose **Open ID** to see attempts, timing, stored input, results and retained `formatting` updates. Use **Workers** to check the worker ID, host, PID, uptime and Redis connection history.

Use disposable data to try **Actions** → **Clone job**. Change the text in the JSON input and confirm. The worker processes a new job with its own ID. To turn off writes and hide payloads, change `dev: true` to `dev: { actions: false, payloads: false }` in `stack.config.ts` and restart dev. You can also run `bun run stack jobs dashboard` for an independent read-only session while Redis is available.

When developing the dashboard itself, run `bun run dashboard:build` from the repository root after changing its UI and restart the session to load the rebuilt assets. Installation and package preparation run this build automatically.

### Optional submission demo

For a separate writable QueueDash demo, start the development session with `COMPOSE_PROFILES=queuedash bun run stack dev`. Open <http://127.0.0.1:3001> and submit `formatMessage` to `utilities` with data such as `{"text":"hello jobs"}`. This bypasses producer validation. The worker validates the job before execution. Keep the Compose discovery prefix in `QUEUES_CONFIG_JSON` aligned with `stack-example:development` in the jobs registry. Use only disposable development data.

The example selects a five-second development drain period through `JOBS_SHUTDOWN_TIMEOUT_MS`; production inherits Stack's thirty-second default unless overridden. See [background jobs](../../packages/stack/docs/consumer/jobs.md) for serialization, shutdown, standalone usage, and deferred capabilities.

## Optional logging and structured errors

The example opts into evlog through shared `src/server/plugins/logging.ts`, composed by `setupPlugin` and reused on the root app and route modules. **Try a structured API error** calls a typed 409 endpoint. The same guard runs in a native `MutationCache` callback and the endpoint's mutation `onError`, retaining `orderId` inference. Native validation and ordinary statuses remain available.

From the repository root, use `bun run stack logs`, `bun run stack logs errors`, or `bun run stack logs --json`. Files default to this example's `.evlog/logs`; set `LOG_DIR` to share another directory between server and commands. Runtime logging needs no external account. The CLI owns its tested evlog version and disables usage telemetry. See [the logging guide](../../packages/stack/docs/consumer/logger.md) for options and type boundaries.

## Environment files

Run `bun run stack dev`, or `bun run stack build` followed by `bun run stack preview`, without supplying application environment variables in the command.

The example commits public configuration and explicitly fake secret-classified strings:

- `env/client/.env` contains `CLIENT_PUBLIC_STATIC`, fixed in the browser build.
- `env/client/.env.development` and `.env.production` contain `CLIENT_PUBLIC_DYNAMIC` with distinct development and production values.
- `env/server/.env.development` and `.env.production` contain `SERVER_PUBLIC_DYNAMIC`, `SERVER_SECRET_DYNAMIC`, with different development and production values.
- `env/server/.env` contains `SERVER_PUBLIC_STATIC` and the dummy `SERVER_SECRET_STATIC`.
- Stack owns NODE_ENV and APP_ENV alongside HOST/PORT. Dev and preview default to the development profile. Build, start, and worker default to production. `bun run stack start --env staging` selects staging configuration while retaining production runtime behavior.

Schemas describe types, exposure, and timing. Each setting is declared and assigned in the same directory: browser configuration in `client/`, backend configuration and credentials in `server/`. Vite loads client values directly during development, using the selected profile; production startup loads the two directories independently. It derives the client dynamic keys from the client schema and delivers their validated values through HTML injection. The schemas do not import each other, and app code maintains no exposure key lists. The client schema supports both static and dynamic public values; credentials never belong there. Browser static values require a production rebuild. Development client dynamic values update on page reload; production client dynamics and backend values require a server restart. The Bun server reads all four server demo values at startup; its static classification adds build validation without embedding server values in the browser.

Each directory has a `.env.example`. Copy `env/client/.env.example` to `env/client/.env.development.local` for public browser overrides. Copy `env/server/.env.example` to `env/server/.env.development.local` for personal backend settings and credentials. For a real integration, declare its credentials in the server schema and put their values only in that local file. For example:

```dotenv
# env/server/.env.schema (declaration, committed)
# @optional @type=string
OPENAI_API_KEY=
```

```dotenv
# env/server/.env.development.local (values, ignored)
OPENAI_API_KEY=your-personal-key
```

For production, put public browser overrides in `env/client/.env.production.local` and backend settings/credentials in `env/server/.env.production.local`. Create them on the host or mount them at those locations relative to the example directory inside the container. With Coolify or Docker, keep the production command as `bun run stack start` and supply these runtime files through deployment file mounts. Keep local files out of image build contexts; they are not part of the committed example.

Varlock's precedence, from lowest to highest, is schema defaults → `.env` → `.env.local` → `.env.<mode>` → `.env.<mode>.local` → process environment. Use the mode-specific local files for credentials: `.env.local` applies to both modes, and committed mode values override it. A production start never loads `.env.development.local`. The example has narrow Git exceptions for its public files; all local overrides remain ignored. See [Varlock's environment rules](https://varlock.dev/guides/environments/).

## Try the environment sandbox

Open `/` and compare `CLIENT_PUBLIC_STATIC` with `CLIENT_PUBLIC_DYNAMIC`. Click **Fetch server envs** to call `/api/env`, which returns exactly `SERVER_PUBLIC_STATIC`, `SERVER_PUBLIC_DYNAMIC`, `SERVER_SECRET_STATIC`, and `SERVER_SECRET_DYNAMIC` with `Cache-Control: no-store`.

The `SERVER_SECRET_*` values are long dummy strings for teaching sensitivity and timing. This endpoint deliberately returns them, because this example contains no real credentials. It does not serialize the whole server environment. Real secrets must never be assigned to these demo variables or added to this response. Secret classification alone does not prevent application code from returning a value; automatic response scanning is disabled in this example.

1. Run `bun run stack dev`. Edit the static client value in `env/client/.env`; Vite reloads the browser configuration. Change client dynamic values in `env/client/.env.development` and reload the page. For backend values in `env/server/.env.development`, the CLI restarts the HTTP server, worker, and frontend automatically; fetch again once they are ready.
2. Stop dev. Run `bun run stack build`, then `bun run stack preview --env preview`. The browser static value comes from the build and dynamic values come from each directory's `.env.preview` profile. Server static values come from `env/server/.env` at startup.
3. Stop preview, change `CLIENT_PUBLIC_DYNAMIC` in `env/client/.env.preview.local` and the server dynamic values in `env/server/.env.preview.local`, then run `bun run stack preview --env preview` again **without rebuilding**. Reload and fetch to see the changed values.
4. Change `CLIENT_PUBLIC_STATIC` and restart without rebuilding: the browser still displays the built value. Rebuild and restart to update it. For server static values, startup reads the current file value; this example's Bun build does not inline server `ENV` reads. Static server values must still pass validation during builds.

Fetches read the server's startup snapshot; they do not reload `.env` files. Each directory has a `.env.example` for creating ignored local overrides.

## Production wiring

`bun run stack build` validates static inputs and builds the browser in `dist/client/` and Bun server in `dist/server/`, publishing `dist/manifest.json` only on success, without requiring deployment overrides or real credentials. Production deployments run `bun run stack start` for HTTP and `bun run stack worker` for each worker, with deployment-provided dependencies. The two processes load the production profile and host-local overrides. Change `CLIENT_PUBLIC_DYNAMIC` in `env/client/.env.production.local` to reuse the same artifacts for another deployment. Production Elysia serves the browser build and API from one origin. Stack owns `HOST=127.0.0.1`, `PORT=3000`, `NODE_ENV=development`, and APP_ENV defaulting to NODE_ENV; override them in server files without redeclaring validation. For container access through published ports, set `HOST=0.0.0.0` in the production server file. Vite derives only the API proxy target from those connection settings; it resolves client envs locally.

The server entry calls `startServer(() => import("./app"))`: configuration initializes before application modules read `ENV`, and production startup prepares HTML with client configuration. No environment-fetch endpoint is registered. CLI development watches the entry; production startup reads the successful build manifest and hands off to Bun without an ongoing CLI parent. Stack reuses that validated server snapshot without resolving providers twice. `stack({ api: true })` handles the browser's native Varlock plugin, proxy, and local client-env resolution with no repeated addresses or ports. Browser `main.tsx` is identical in both modes. Both Bun configurations disable native dotenv loading. `bun run stack env codegen` regenerates the committed local types; generated files are excluded from formatting and linting.

Server environment file edits restart all development processes so the Vite proxy, HTTP server, and worker pick up the same settings. Restart manually for external imports or newly created schema directories. Client dynamic file changes take effect on reload. Development runs the loader inside Bun, so code-triggered process restarts also resolve a fresh snapshot. Production resolves a startup snapshot: restart `bun run stack start` after changing its values. Native redaction and response scanning are disabled; applications own secret-handling discipline. See [the environment guide](../../packages/stack/docs/consumer/env.md) for schema rules, the unpatched Varlock integration, optional provider setup, and separate-origin bootstrap considerations.

The backend artifact keeps package imports external, so deployment needs the installed Stack package, its dependencies, environment schemas, and the built `dist/` artifacts, including packaged migrations. It is not a standalone binary. Installed-package qualification covers browser builds and source-free database startup; automated browser E2E remains deferred.

## Authentication

Start `bun run dev` and open `/auth`. Use password signup/sign-in, OTP, magic links, verification and password reset. After signing in to an unverified account, use its Verify email button; verified accounts show their status. Links are printed on their own lines, and OTP messages show a labeled code. Delivery appears in the server console and every connected browser automatically. `/organizations` creates organizations, and `/organizations/<slug>` lists members and invites more. Accept invitation IDs logged during development at `/invitation?id=<id>` after signing in with the invited address. Minimal views live under `src/features`; files under `src/routes` own routing.

`src/client/auth.ts` is the browser client. `src/server/auth/config.ts` exports connection-free native options for offline schema generation. `src/server/auth/instance.ts` supplies the app-owned SQLite connection and runtime credentials. Run `bun run stack auth generate --yes` after changing native additional fields or plugins, then `bun run stack db generate --name auth-change` and `bun run stack db migrate`. Never hand-edit `src/server/database/auth.generated.ts`.

The [Email Block](../../packages/stack/docs/consumer/email.md) handles all five delivery callbacks. Preview sends through Mailpit at `smtp://127.0.0.1:1025`. Production Compose sets `EXAMPLE_AUTH_MAIL_URL=smtp://mailpit:1025`. Change any older HTTP override to an SMTP URL without credentials. Port 8025 still serves the inbox. This demo permits plaintext SMTP only for local testing. For real delivery, pass a configured email client to `createAuthOptions` and set deployment-specific `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL`. Social providers can be added through native `socialProviders` runtime options and `authClient.signIn.social`; no OAuth credentials are needed to run the example. See the [Auth guide](../../packages/stack/docs/consumer/auth.md).

Use the same client for an application notification. With preview running, run this from `examples/fullstack` to send a sample export link to the local inbox.

```sh
bun --no-env-file --eval 'import { mailpitEmail, notifyExportReady } from "./src/server/email"; await notifyExportReady(mailpitEmail("smtp://127.0.0.1:1025"), "ada@example.test", new URL("http://localhost:3000/exports/1"))'
```

## Background workers

Run `bun run stack dev` to start Compose, HTTP, the frontend, and the dedicated worker. Server source edits drain the worker before its replacement starts. Set `JOBS_CONCURRENCY` in your Varlock environment profile to change the per-worker limit. Jobs under `src/server/jobs/queues/` receive `{ db, logger }` through the job helper defined in `jobs/context.ts`. The database connection is shared across queues and each attempt gets its own logger.

Production runs HTTP and workers from the same build. Use `bun run stack worker --check` to verify a built worker and `bun run stack worker` to consume jobs. Each worker replica reads its own concurrency limit at startup.

Build one image from the repository root with `docker build -f examples/fullstack/Dockerfile -t stack-example:local .`. Set `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` before starting Compose. The example runs HTTP and two worker replicas from that image, with Redis and SQLite on the same host. Mailpit captures demo auth email at `http://127.0.0.1:8025`. Run `bun --no-env-file scripts/smoke-jobs-production.ts` from the repository root to verify the deployment with disposable containers and volumes.
