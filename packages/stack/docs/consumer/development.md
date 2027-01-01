---
title: Development tooling and services
description: Understand Stack's managed frontend/backend development session, Vite tooling, environment restarts, Compose dependencies, and development diagnostics.
type: reference
topics: [development, vite, compose, browser-logs, watching]
related:
  title: Related
  links: [cli.md, frontend.md, backend.md, env.md, logger.md, application-patterns.md]
---

# Development tooling and services

Use `bunx --no-install stack dev` from the application root to run detected capabilities as one development session. `src/index.html` enables the frontend and `src/server/index.ts` enables the backend. `src/server/worker.ts` enables a dedicated jobs worker. Each entry can run on its own. See [application patterns](application-patterns.md) for configuration and layout, and [CLI diagnosis](cli.md) for checking detection.

For protected views, [declare development identities](auth.md#development-login-for-agents-and-e2e-tests) and run `bunx --no-install stack auth login --as admin` from the application directory. Add `--playwright` to get browser storage state for E2E tests.

## Database startup

On the `development` profile, `stack dev` waits for Compose readiness, applies pending [managed database migrations](database.md#migration-ownership-and-diagnostic-boundaries), then runs the `dev.pre` script and launches the frontend, backend and worker. If migration fails or is interrupted, Stack skips both dev scripts and the app, then follows the configured Compose cleanup policy.

This happens once per session. After adding a migration or changing the database target, restart `stack dev` or run `stack db migrate` against the intended database. See the [upgrade checklist](upgrades/README.md) if a script already handles migrations.

## Toolchain and public origin

Install Bun and application-local Vite+ tooling. Run direct Vite+ commands with `bun --bun vp <command>`; a global installation is optional. Stack's CLI resolves the installed frontend tool and runs delegated JavaScript tools on Bun. `bun --bun vp dev` starts Vite directly; the Stack CLI manages the combined application lifecycle.

The [Stack Vite preset](frontend.md) combines React, file-route generation, optional public-client environment delivery, and optional API proxying. With `stack({ api: true })`, the browser uses its own origin for `/api`, and Vite forwards those requests to the backend. Stack reads only connection settings and dependencies from the server schema to derive that target; unrelated credential resolvers do not run. Wildcard backend binds map to loopback for proxy connections.

Stack selects available ports after the pre script. The managed Vite proxy and worker use the selected backend `PORT`. Vite has its own preferred port (default 5173) and skips busy ports unless you set `server.strictPort: true`. Open the URL printed at startup. An inferred `APP_ORIGIN` follows the selected browser URL or, for backend-only apps, the API URL. Explicit origins and proxy targets stay fixed.

File-route generation owns generated route output. Keep generated files out of formatting/linting and modify route source instead. Configuration remains native Vite+ configuration at the application root. Public files live under `src/public/`; HTML at `src/index.html` references `/main.tsx` because `src/` is Vite's root.

## Named URLs with Portless

See the [two-app walkthrough](monorepo.md#start-two-full-stack-apps) for a runnable workspace.

Install [Portless](https://portless.sh) separately. Give each application a unique name in its `package.json` dev script. The same script works for frontend-only, backend-only, and full-stack applications.

```json
{
  "scripts": {
    "dev": "portless shop stack dev"
  }
}
```

Use `portless admin stack dev` for a second application. Run `bun run dev` in each directory, or `bun run --filter shop --filter admin dev` from the Bun workspace root. Open the public URLs printed at startup. With the default proxy, `https://shop.localhost/api/orders` reaches the shop backend and `https://admin.localhost/api/orders` reaches the admin backend.

- With a frontend, Stack binds Vite to the listener assigned by Portless. Vite serves the browser and hot updates through the named URL. If the API runs separately, the managed proxy still reads its target from `env/server`.
- With both entries, use `stack({ api: true })` and `startServer` as usual. Stack assigns a private loopback port per session and shares it with the managed Vite proxy. Each API keeps its port across restarts. An explicit `api.target` still selects that target.
- With just a backend, `startServer` listens directly on the assigned port.

Stack detects `PORTLESS_URL` together with `PORT` during `stack dev`. Keep browser requests relative to the current origin. Use server [`ENV.APP_ORIGIN`](env.md) for absolute links and auth callbacks. A custom backend must honor the supplied `HOST` and `PORT`. Without Portless, `PORT` keeps its normal backend meaning and Vite uses its own settings. Portless does not manage ports published by Docker Compose.

## Watching and session ownership

A worker-only application uses `stack dev` for watched development. With HTTP and worker entries, `stack dev` runs the backend in producer-only mode and starts the worker entry in its own process. Edits under `src/server/` and changes to shared files imported by either entry under `src/` drain and restart the managed backend and worker. Vite handles browser-only edits. Compose stays available throughout the reload.

Declare shared packages in the consuming member's dependencies with `"@workspace/ui": "workspace:*"` and export their source files. Vite follows linked browser modules and applies hot updates in each app. Stack discovers direct workspace imports in the backend and worker, then follows declared workspace dependencies transitively. Changes in those packages drain and restart the server processes in each consuming app. Browser-only packages leave the backend running. Reinstall and restart development after changing the workspace dependency graph.

Without a worker or workspace dependencies, Stack uses Bun's code watcher for the backend. Frontend/backend output has distinct labels, including stderr, and screen clearing is disabled. Native tool colors are preserved in terminals. `NO_COLOR` disables colors; `FORCE_COLOR` can force them.

An unexpected application process exit stops its siblings and fails the session. Ctrl+C stops application processes and the optional dashboard, then managed Compose services. Use one managed session per Compose project. HTTP port selection does not change published Compose ports.

### Jobs dashboard

Set `jobsDashboard: { dev: true }` in `stack.config.ts` to start the [Jobs dashboard](jobs-dashboard.md#start-with-dev-or-preview) after the pre script. Dev enables job changes and exposes sensitive payloads. For read-only inspection with hidden payloads, use `jobsDashboard: { dev: { actions: false, payloads: false } }`. The dashboard prints a private loopback link under `[dashboard]`. It starts at port 7085 and skips busy ports, so multiple workspace apps can each have a dashboard.

The dashboard keeps its link during ordinary backend and worker reloads. Restart dev after editing queue definitions or Stack configuration. A full restart triggered by server environment changes issues a fresh link. A missing registry or an unsupported Redis connection can stop the dashboard while the rest of the session keeps running.

### Watch behavior

| Change                                                               | Development behavior                                                                                                         |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Browser source/routes                                                | Native Vite/React/router tooling handles updates                                                                             |
| Backend imports/source                                               | Stack drains HTTP and worker on source edits when a worker or workspace dependency exists. Otherwise Bun reloads the backend |
| Files under an existing `env/server/` with a backend or worker entry | Stack restarts every detected application process with refreshed settings                                                    |
| Client schema sources                                                | Vite tracks schema configuration dependencies; dynamic client values are read when HTML is prepared                          |
| Newly created schema directories or external server-schema imports   | Restart `stack dev` manually                                                                                                 |
| `docker-compose.dev.yml`                                             | Restart `stack dev` manually                                                                                                 |

Compose dependencies stay running while application processes restart. Stack does not provide general infrastructure reconfiguration or recovery after readiness succeeds.

Managed backend termination and server-environment restarts allow `JOBS_SHUTDOWN_TIMEOUT_MS` plus 2,500 milliseconds of connection-cleanup time before forcing the process group to exit. The CLI resolves only that setting to select the budget, leaving unrelated credentials to backend startup. Worker-enabled projects use the same graceful shutdown on source edits. Restart manually for changes outside the app and its linked source packages. See [jobs lifecycle](jobs.md#standalone-runtime-and-shutdown).

## Preview a local build

From the application root, run `stack build` followed by `stack preview` to serve the built application locally. In the Stack repository, use `bun run stack build` and `bun run stack preview` for the fullstack example. Open <http://localhost:3000> for the app or <http://localhost:8025> for its Mailpit inbox. Preview uses `NODE_ENV=production` and defaults to the `development` Varlock profile. Use `stack preview --env preview` for an application-owned preview profile. The built HTTP server serves browser assets on its own port (3000 by default). A built worker runs in a separate Bun process.

Put preview dependencies in `docker-compose.preview.yml` at the application root. Stack appends `-preview` to the resolved Compose project name to isolate Compose-managed containers and project-scoped volumes. Bind mounts, external volumes, and volumes with explicit names still use their configured locations. Preview uses the same policies as development, selected independently in `compose.preview`. Dev and preview can publish the same host ports, so stop dev first or configure separate ports in both Compose and Varlock.

## Development Compose dependencies

Put optional development dependencies in exactly `docker-compose.dev.yml` at the application root. This behavior is independent of whether the app uses Stack's Database Block. Without that file, `stack dev` performs no Docker checks or operations.

With the file present and Stack managing startup, Stack checks Docker CLI, Compose, and daemon access, then starts the whole Compose project and waits before launching application processes. The native readiness timeout is 120 seconds. Image pulls and builds can take additional time. Define healthchecks for dependencies that must accept connections before the application starts. A service without a healthcheck only needs to be running to satisfy Compose waiting.

```yaml
services:
  mailpit:
    image: axllent/mailpit
    ports:
      - "127.0.0.1:1025:1025"
      - "127.0.0.1:8025:8025"
```

Configure images, volumes, healthchecks, ports, profiles, and service environments through Docker Compose's native configuration. Stack uses normal Compose selection; it does not choose services or activate additional profiles. Application Varlock files are not automatically loaded or forwarded to Compose. When Compose needs a few declared server values, list just those keys in `stack.config.ts`. Use a separate list for development pre/post scripts.

```ts
import { defineConfig } from "@prinpo/stack/config";

export default defineConfig({
  devEnv: {
    compose: ["DEV_POSTGRES_PASSWORD", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"],
    scripts: ["SEED_BUCKET"],
  },
  scripts: { dev: { pre: "prepare:dev" } },
});
```

Use a plain `stack dev` or `portless shop stack dev` script. Stack resolves the selected keys and their dependencies once at session startup and adds only the listed values to each recipient's inherited environment. Restart the session to refresh them. Existing process variables still pass through. The standard server, Stack database commands and scripts using `loadServerEnv` load their own configuration. They need no outer `stack env run --server --inject vars` wrapper. Explicit `stack docker` operations and preview retain Docker's own environment rules.

Set `compose.dev` or `compose.preview` in [Stack configuration](cli.md#configure-lifecycle-ownership) to choose the policy for that session.

- `managed` starts and stops the whole Compose project, including services that were already running. Containers and volumes are preserved.
- `start-only` starts the project and waits for readiness. Services stay running after the session or a partial startup.
- `external` leaves Compose under the developer's control. Use [explicit `stack docker up` and `stack docker down` commands](cli.md#start-and-stop-local-dependencies) to manage those services independently.

Both policies that start Compose hold a lock for the same Docker daemon and project for the duration of the session. Once managed startup begins, interrupted or failed startup triggers a stop attempt, including partially started services. Prerequisite-check failures leave the existing project alone. Shutdown stops application processes, runs the registered `post` script, and makes one bounded managed Compose cleanup attempt. Cleanup failure makes an otherwise successful session fail and preserves earlier failures and interrupts.

## Development diagnosis and explicit browser logs

Use `bunx --no-install stack doctor --json` to check structural detection and `bunx --no-install stack logs errors --json` for persisted request failures. Read [CLI workflows](cli.md) for selecting directories, tracing request IDs, and interpreting the limits of each check.

For explicit development output shared with browsers, use Stack's existing helper:

```ts
import { browserLog } from "@prinpo/stack/browser-log";

browserLog("Loaded invoice", { invoiceId });
```

The CLI wires backend forwarding automatically and the standard Vite preset supplies the receiver. Calls reach the server console and every connected browser; backend-only development retains server output. See [logging](logger.md) for best-effort delivery, production exclusion, and auth link/code logging. Ordinary `console` calls do not become browser broadcasts.
