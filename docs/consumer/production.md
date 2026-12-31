---
title: Build and production lifecycle
description: Build credential-free Stack artifacts, supply deployment configuration, start managed migrations and serving, and close application resources on shutdown.
type: reference
topics: [production, build, deployment, runtime-configuration, migrations, shutdown]
related:
  title: Related
  links: [cli.md, env.md, database.md, auth.md, backend.md, jobs.md, logger.md]
---

# Build and production lifecycle

Use `stack preview` to exercise a build locally with its dependencies. Reserve `stack start` and `stack worker` for production deployments. They are independently supervised Bun entry points for HTTP and jobs. A Docker image can expose both commands and run one per service. Custom output for Vercel or Cloudflare Workers requires application-owned packaging and a compatible platform entry point. Stack's CLI targets Linux with Bun. The deployment owns infrastructure, process supervision, credentials, and backups.

## Build contract

```sh
bunx --no-install stack build
bunx --no-install stack build --env staging
```

Build sets `NODE_ENV=production`, chooses `APP_ENV` from `--env`, inherited `APP_ENV`, or production, and validates static settings without resolving dynamic deployment credentials. Classify deployment-specific settings as dynamic; a static setting with a dynamic dependency fails validation. See [environment](env.md) for schema rules.

Stack removes the previous manifest and its owned client, server, and database outputs. It builds browser code through the local Vite+ toolchain and uses Bun to validate server and worker entry points before packaging their modules. It writes `dist/manifest.json` after the build and any registered `post` script succeed. The summary measures the enabled client, server (including worker) and database directories after build scripts finish. `Total` sums those rows. `Standalone` reports the entire deployment separately, including the copied artifacts, manifest, schemas and installed runtime packages. Use that number for a deployment budget and the frontend row for browser assets. Counts are uncompressed regular-file bytes, excluding directories and symlinks. Filesystem allocation, archive sizes and network transfer will differ.

| Artifact             | Purpose                                                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------------------------- |
| `dist/manifest.json` | Version 3 manifest declaring artifacts, database ownership, and registered production startup script names |
| `dist/client/`       | Browser files, including the HTML shell and assets                                                         |
| `dist/server/`       | Packaged application modules under `src/`, plus `index.js` when an HTTP backend exists                     |
| `dist/database/`     | Built database config and complete migration folders when enabled                                          |

Stack packages the local files Bun loads from the HTTP and worker entries, including literal dynamic imports and imported assets. It preserves their relative paths so deferred imports and processor URLs still work. The backend launcher imports `dist/server/src/server/index.ts`, and the worker command runs `dist/server/src/server/worker.ts`. Keep runtime path aliases and `baseUrl` targets inside the application.

Files read only through filesystem calls, computed paths or `new URL()` can fall outside Bun's import graph. Import those assets explicitly or copy them to the expected location under `dist/server/` in a [build post script](cli.md#configure-lifecycle-ownership) before standalone packaging. Read built public assets from `dist/client/`. The standalone root has no `src/` shortcut.

For manual deployment, install runtime dependencies and ship the manifest, enabled artifacts including the complete `dist/server/` tree, required environment schemas and any application-owned runtime assets. Successful build does not prove production credentials or connections are valid.

When root `drizzle.config.ts` enables the managed database, build requires existing migrations and packages complete native folders, including snapshots. With `database: "external"`, the application owns those operations. See [database](database.md) and [CLI migration commands](cli.md).

## Standalone directory

Run `bun run build --standalone` with a `"build": "stack build"` script, or run `bunx --no-install stack build --standalone`. Install the workspace first. Declare Stack and the packages your app imports at runtime in `dependencies`. Stack supplies Varlock for local generated accessors. [Regenerate older modules](upgrades/README.md) that import `varlock/env` directly. Build shared packages first if their exports point to compiled output.

Copy the entire `dist/standalone/` directory, preserving relative symlinks, to a host with Bun and a matching operating system and architecture. From that directory run `bun run start` for HTTP or `bun run worker` for the worker. No workspace checkout or install step is needed. A container can use `COPY --from=build /repo/apps/shop/dist/standalone/ /app/` with `WORKDIR /app`.

The directory contains the manifest, applicable build outputs, installed production dependencies, workspace package code, and conventional client/server `.env.schema` files. Stack skips dotenv value files. Supply deployment values separately. Keep secrets out of schemas, source, public assets and package scripts. Ship additional provider files, custom schema locations or startup tools outside the packaged trees separately. The next build clears the old standalone directory.

Stack keeps the application's production dependency graph, even for packages loaded indirectly. This includes React and React DOM when declared as production dependencies. Put browser-only dependencies in `devDependencies` if no runtime code needs them.

For Stack itself, the default build traces the installed entry points used by the shipped server, worker, compiled database config and linked packages. Literal imports such as `await import("@prinpo/stack/jobs")` work without bundling application code. Stack omits unused Blocks’ dependencies, development tools and redundant files such as source maps and declarations in its own pinned packages. Managed migrations keep the native Drizzle Kit executable and its entry points. Declare Kit directly if the app also needs Kit’s programmatic APIs. OpenAPI’s ordinary `openapi()` plugin can run without shipping a compiler. Keep TypeScript and any sources or tools you use for runtime declaration generation available separately.

Stack conservatively keeps its full runtime for computed package imports, CommonJS loaders, package import maps, aliases of the same Stack installation and startup scripts. That includes registered `start.pre` or `worker.pre` scripts and Bun’s `prestart`, `poststart`, `preworker` and `postworker` hooks. For custom loaders, separately supplied plugins or scripts run outside these commands, request that behavior explicitly.

```sh
bunx --no-install stack build --standalone-full
```

Both modes omit Stack's development tools and skip Kit without managed migrations unless another production dependency requires them. The full option changes Stack dependency selection only. It cannot discover extra application files or install missing dependencies.

For local packages, include assets under `src`, `lib`, `dist`, `assets` or `public`, or list their top-level directory in the package's `files`. Stack also follows the top-level directories named by `exports`, `main` and `module`. It skips source symlinks and reconstructs dependency links inside the artifact. Verify startup outside the repository to catch undeclared dependencies or missing runtime files.

### Example deployment sizes

The current Linux x64 measurements use Bun 1.5.0 and `stack build --standalone`. Both totals count the complete deployment in decimal MB. The baseline at `feced1c` already excluded Stack’s build tools. The current build traces runtime dependencies. The client column is part of the current total, and reductions compare against the published baseline sizes.

| App              | Baseline MB | Current MB | Reduction | Client MB |
| ---------------- | ----------: | ---------: | --------: | --------: |
| Gallery          |      118.99 |      17.64 |     85.2% |      0.29 |
| API              |      118.70 |      11.88 |     90.0% |         — |
| Shop with worker |      119.00 |      20.51 |     82.8% |      0.29 |
| Fullstack        |      218.44 |      63.54 |     70.9% |      0.59 |

The first three apps use an installed tarball from the [monorepo example](https://github.com/prinpo/stack/tree/main/examples/monorepo). The [fullstack example](https://github.com/prinpo/stack/tree/main/examples/fullstack) uses the source link with managed SQLite migrations, Auth, OpenAPI, translations and a jobs worker. Its current build also includes shared form validation and SMTP delivery through Nodemailer. None of the other three deployments includes Nodemailer. The [jobs dashboard](jobs-dashboard.md) runs from the source app and its assets stay out of all four deployments.

For example, the baseline gallery carried the TypeScript compiler and Drizzle ORM through unused integrations. In the fullstack build, the pinned Kit package alone went from 99.68 MB to 7.09 MB by keeping the migration executable and package entry points. Your packages, platform, scripts and migration history affect the result.

## Startup and reusable artifacts

```sh
bunx --no-install stack start
bunx --no-install stack start --env staging
```

Start requires a current `dist/manifest.json` and its advertised artifacts. Rebuild when upgrading from a version 2 manifest. Start sets production mode and the chosen deployment profile, runs the registered `pre` script if present, then hands off to Bun running the built backend or Stack's frontend-only server. Ship the app's `package.json` and any files and dependencies used by its registered startup scripts. The deployment supervises the resulting process.

Standard backend [startup](backend.md) resolves and validates server configuration before importing application modules. Production resolves public client dynamic values separately and injects them into an in-memory HTML shell before browser modules evaluate. Static public client values remain compiled into the browser artifact.

The same artifact can run under different dynamic settings; configuration changes require restarting startup.

Use `HOST=0.0.0.0` when a deployment must listen beyond container loopback; defaults are `HOST=127.0.0.1` and `PORT=3000`. Set values through declared server configuration or process overrides, without redeclaring Stack-owned connection schemas. Keep Bun's automatic dotenv loading disabled and let Varlock select profile files.

`stack start` and direct startup with `NODE_ENV=production` require the configured `HOST` and `PORT`. If the address is busy, startup fails with `EADDRINUSE` before managed migrations or application imports. This applies to backend and frontend-only deployments. Local `stack preview` can still choose the next available port.

Frontend-only startup reads connection settings and public client dynamics without resolving unrelated backend credentials, unless a managed database requires full server configuration for migration. Public runtime HTML uses `Cache-Control: no-store`; avoid deployment caching that would retain another deployment's configuration.

## Migrations and auth readiness

When a managed database is enabled, `stack start` runs its packaged migrations before application import and listening. This includes frontend-only applications with database configuration. Migration failure prevents startup. A built backend launched through Bun also reads the database policy from its manifest. A direct source launch in production reads that policy from `stack.config.ts`. Both honor `database: "external"`.

The deployment owns rollout coordination and recovery, including avoiding simultaneous managed migrations across replicas. Provision, reset, and seed operations remain application workflows.

Standard backend startup waits for plugins and checks registered auth configuration before opening the listener. Enabled wrapped auth delivery flows need production senders; development console delivery does not satisfy that requirement. See [authentication](auth.md). `doctor`, `auth check`, and successful SQL generation do not prove those runtime requirements.

Keep production credentials and session storage separate from development. [Development login](auth.md#production-isolation) is disabled for built entry points, including preview. Test fixtures can still write data to any database you give the development backend.

Registered jobs producers must reach datastore readiness before HTTP opens. Supply the same Redis connection, queue names, and prefix to HTTP and worker replicas.

## Deploying workers

Use the same build for both services. Finish migrations, then run `stack worker --check` with the deployment profile to initialize the configured queues, handlers, and sandbox contexts. This command starts a fresh process and exits before fetching a job. Supervise each consuming replica with `stack worker`. For a worker-only deployment with a managed database, arrange the migration step separately.

To distinguish replicas in the [Jobs dashboard](jobs-dashboard.md#identify-a-worker), set `STACK_WORKER_SERVICE` in the worker environment or supply `DOCKER_SERVICE_NAME` as a fallback. Worker IDs, hostname, PID, service label, start time and concurrency are visible to clients allowed to list Redis connections. Use non-sensitive labels. A reconnect can change the Redis client ID while the worker ID stays the same.

Production commands never start the dashboard. For authorized inspection, run the [remote dashboard](jobs-dashboard.md#connect-to-a-remote-deployment) from a matching source checkout on your workstation. Keep its listener private.

During a rolling deployment, make every consumer understand a new job name or input shape before enabling producers that submit it. Unknown job names and inputs rejected by the worker schema fail permanently. For an incompatible payload, register a distinct job name and keep the old handler until queued, delayed, and retrying work has drained.

Configure your supervisor to restart a worker that exits with status 1. If any queue’s consumer loop stops unexpectedly, Stack logs the runtime and queue to stderr, closes all queues in that process, and exits 1. Ordinary job failures and temporary Redis errors leave the worker running. Monitor queue progress as well as process status to catch a blocked consumer or a prolonged outage. See [worker shutdown](jobs.md#standalone-runtime-and-shutdown).

## Serving behavior

The normal full-stack origin serves `/api` and built browser assets together. Root HTML, explicit `index.html`, and SPA navigation share the prepared shell; unknown API paths, missing assets, and application failures retain their error behavior. GET/HEAD handling is supported. Backend-only startup omits browser serving; frontend-only startup uses a lightweight Bun server without Elysia application code.

Use [backend serving helpers](backend.md) for custom assets, API prefixes, or HTML transforms. Application transforms run before Stack's dynamic-client injection in standard startup. Active development `browserLog` output is excluded from built execution; the complete helper is inert even when a built app is launched with development mode. Ordinary JavaScript argument evaluation still occurs.

## Shutdown and diagnosis

`startServer` handles SIGINT/SIGTERM, reports stopping, and calls `app.stop()` by default. Stack stops HTTP admission, waits for admitted requests, then closes that process’s jobs producer before the application cleanup callback. A worker receiving SIGTERM drains its own active attempts within `JOBS_SHUTDOWN_TIMEOUT_MS`. Attach native application `onStop` hooks to close database clients and other resources. A custom `onStop(status, app)` startup option replaces the default stop action; it must perform the required shutdown. Failures are reported with a failing exit status, and Stack still attempts to stop the listener. See [backend helper options](backend.md).

Without a Jobs producer, `startServer` gives HTTP requests and cleanup 30 seconds in total by default. Set `shutdownTimeoutMs` in the [startup options](backend.md#shutdown-and-resource-ownership) to fit your deployment. With Jobs, allow the configured Jobs grace period plus 2,500 ms before supervisor escalation.

Production logging uses native JSON stdout and disables default development file persistence. Send stdout/stderr to deployment-owned aggregation. `stack logs` reads local event files; it does not fetch remote production logs. Diagnose startup from the failing phase's actual output: manifest/artifact checks, configuration resolution, migration, auth validation, then listen. Read [logging](logger.md) for public error projection and application request context.

## One image with independently scaled workers

From the repository root, build the fullstack example image and run its production Compose project. The `app` service runs `stack start` and each `worker` service runs `stack worker` from the same image. The example sets a 35-second container stop grace period for the 30-second jobs drain and 2.5-second cleanup allowance.

```sh
docker build -f examples/fullstack/Dockerfile -t stack-example:local .
# Set BETTER_AUTH_SECRET and BETTER_AUTH_URL first.
docker compose -f examples/fullstack/docker-compose.production.yml up -d
docker compose -f examples/fullstack/docker-compose.production.yml up -d --scale worker=4
```

The example starts two worker replicas after HTTP has finished migrations and passed its healthcheck. Redis uses append-only persistence, a named data volume, and the `noeviction` memory policy. The app and workers share a SQLite volume on one host. Mailpit captures demo auth emails and publishes its inbox on loopback. Real deployments supply their own mail delivery and credentials.
