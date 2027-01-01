---
title: Liveness, readiness and deployment checks
description: Define bounded dependency checks, mount Elysia probes and run an explicit preflight from source or a standalone build.
type: reference
topics: [production, readiness, liveness, jobs, deployment, observability]
related:
  title: Related
  links: [backend.md, jobs-dashboard.md, production.md, cli.md, env.md]
---

# Liveness, readiness and deployment checks

Use **liveness** to tell a supervisor that the HTTP process can answer requests. Use **readiness** to decide whether to send it traffic. A temporary outage of an optional service can leave the application usable. Keep that service out of the restart decision.

## Define the checks

Export a definition from a trusted server module such as `src/server/readiness.ts`. Importing the definition schedules no work. This example assumes the application has configured two private status URLs in its [server environment](env.md).

```ts
import { ENV } from "@prinpo/stack/env";
import { defineReadiness } from "@prinpo/stack/readiness";

async function reachable(url: string, signal: AbortSignal) {
  const response = await fetch(url, { method: "HEAD", signal, redirect: "error" });
  return response.ok;
}

export const readiness = defineReadiness({
  timeoutMs: 1500,
  critical: {
    inventory: (signal) => reachable(ENV.INVENTORY_STATUS_URL, signal),
  },
  optional: {
    suggestions: {
      timeoutMs: 500,
      check: (signal) => reachable(ENV.SUGGESTIONS_STATUS_URL, signal),
    },
  },
});
```

Call `await readiness.check()` for a report. A check passes when it returns `true` or finishes without a return value. Return `false` or throw to fail. Checks run concurrently. Each check has a 2,000 ms default timeout, adjustable for the definition or individually. Use positive integer milliseconds. Stack aborts the supplied signal on timeout. Forward it to your client and configure driver deadlines. In-process timers require a responsive event loop. A synchronous loop can block the whole server.

Concurrent requests share unfinished checks. If a timed-out operation ignores cancellation, its check continues to report a timeout until the operation settles. This limits outstanding work during an outage. Keep checks read-only, inexpensive and independent. Close temporary resources in the check itself.

| Outcome                               | `ok`    | `status`      | HTTP readiness | Preflight exit |
| ------------------------------------- | ------- | ------------- | -------------- | -------------- |
| All checks pass                       | `true`  | `ready`       | 200            | 0              |
| Only optional checks fail or time out | `true`  | `degraded`    | 200            | 0              |
| Any critical check fails or times out | `false` | `unavailable` | 503            | 1              |

A report includes `checks` with each check's public `name`, `critical` flag, `status` (`passed`, `failed` or `timeout`) and `durationMs`. Stack excludes exceptions, causes, stack traces and return values. Use 1–64 unique names of up to 64 characters, starting with an ASCII letter or digit and continuing with letters, digits, dots, underscores or hyphens. Keep credentials, hostnames and tenant data out of names and application logs.

## Serve probes

Register one plugin instance in the [shared backend setup](application-patterns.md#shared-backend-setup). Reuse that setup in the application and route modules.

```ts
import { readinessPlugin } from "@prinpo/stack/readiness";
import { Elysia } from "@prinpo/stack/server";

import { readiness } from "../readiness";

export const setupPlugin = new Elysia({ name: "app:setup" }).use(readinessPlugin(readiness));
```

- `GET /live` returns HTTP 200 with `{"ok":true,"status":"live"}` without running dependency checks.
- `GET /ready` runs the definition and returns only `ok` and `status`. Enable `readinessPlugin(readiness, { details: true })` for a private endpoint that can disclose check names and timings.
- Both responses use `Cache-Control: no-store`. Configure your proxy or network policy to restrict access and probe frequency. For the Vite development origin, include `/live` and `/ready` in [additional backend routes](frontend.md#additional-backend-routes).

For custom paths, use `.get("/api/live", () => liveness())` and `.get("/api/ready", () => readinessResponse(readiness))` on your Elysia application. Both helpers come from `@prinpo/stack/readiness`. The plugin leaves startup, shutdown and deployment decisions to the application.

## Run deployment preflight

Ordinary Doctor and build do not run these probes. To run them explicitly, name the module exporting `readiness` or a default `defineReadiness(...)` result.

```sh
bunx --no-install stack preflight --module ./src/server/readiness.ts --env staging --json
```

For a standalone application, include the module and its imports in the production graph. Add the jobs registry too if you need [queue status](jobs-dashboard.md#read-queue-status).

```ts
import { defineConfig } from "@prinpo/stack/config";

export default defineConfig({
  standalone: {
    entries: {
      readiness: "src/server/readiness.ts",
      queues: "src/server/jobs/index.ts",
    },
  },
});
```

After building, run these from the deployment root. `--entry` resolves the name from the build manifest under `dist/server`. A direct path such as `--module ./dist/server/src/server/readiness.ts` also works.

```sh
bunx --no-install stack preflight --entry readiness --json
bunx --no-install stack jobs status --entry queues --json
```

Both commands use `NODE_ENV=production` and select the profile from `--env`, then `APP_ENV`, then `production`. They load server settings in a separate Bun process. Its output stays out of the report. The overall deadline includes provider resolution, module import and checks. Set `--timeout-ms 15000` to change the 10,000 ms default. A configuration problem, loading failure or overall timeout exits 1 with `ok: false` and a short `error` code. Check settings with `stack env` and confirm the module export and path.

The commands execute trusted application code with deployment credentials. Keep HTTP and worker startup, migrations and other side effects out of the import graph. The CLI runs no lifecycle scripts or Compose services. A preflight process has no access to the live server's in-memory clients. Supply resources in the check when it runs independently. Use `stack worker --check` to verify worker initialization.
