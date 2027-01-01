---
title: Jobs dashboard
description: Start a private Jobs dashboard, inspect BullMQ queues and worker heartbeats, and manage individual jobs.
type: workflow
topics: [jobs, dashboard, queues, workers, redis, observability, production]
related:
  title: Related
  links: [jobs.md, readiness.md, cli.md, logger.md, env.md, production.md]
---

# Jobs dashboard

For a shared, read-only view over native BullMQ or Stack queues, see the [Workers dashboard service](https://github.com/prinpo/stack/tree/main/packages/workers-dashboard). Its Bun executable and Docker image use an explicit queue allowlist and a Redis secret. Operators must protect the service with network controls and an authenticating proxy. The service never loads the local registry or enables CLI actions.

If you [start the dashboard with dev or preview](jobs-dashboard.md#start-with-dev-or-preview), open the private link printed under `[dashboard]`. For a separate read-only session, run the following command from the source application root. The dashboard needs Redis. The application and worker can be offline.

```sh
bunx --no-install stack jobs dashboard
```

Open the **full private link** in the terminal. Keep it out of tickets, recordings and shared logs. Anyone with local access and the link can use the session's permissions. Each session starts at `127.0.0.1:7085`. If that port is busy, Stack tries 7086, 7087 and so on until it finds a free port or reaches 65535. For a separate session, use `--port 4310` to start at a different port or `--port 0` to let the operating system choose one.

Stop the dashboard with Ctrl+C and close the tab. Neither the application nor the deployed standalone directory serves this UI.

Stack loads the server environment and imports the named `jobs` export from `src/server/jobs.ts` or `src/server/jobs/index.ts`, in that order. Use the same [registry as the worker](jobs.md#queue-registry-and-worker-entry). For another layout, pass the path to the definitions module.

```sh
bunx --no-install stack jobs dashboard --registry ./src/background/registry.ts
```

**Only import trusted, side-effect-free definitions.** The CLI evaluates local application modules and the server schema, including any configured providers. Keep initialization in `defineJobContext` or the worker entry. During inspection Stack blocks server and frontend startup, production migrations, worker startup, Jobs runtimes and its default BullMQ connection factory. This cannot sandbox arbitrary top-level application code, custom drivers or unrelated network calls. Never supply the worker or server entry. The CLI starts no Compose services, lifecycle scripts, migrations, worker handlers or job consumers. Restart after editing definitions or changing configuration.

## Read queue status

For a one-time production snapshot, use the same trusted registry without opening the dashboard.

```sh
bunx --no-install stack jobs status --json
bunx --no-install stack jobs status --registry ./src/background/registry.ts --env staging --json
bunx --no-install stack jobs status --entry queues --json
```

The default source paths match the dashboard. Use `--entry` for a [declared built registry](readiness.md#run-deployment-preflight) or `--registry` with its exact path under `dist/server`. The command loads server settings with `NODE_ENV=production`. The profile comes from `--env`, then `APP_ENV`, then `production`. It uses the registry's own Redis URL or host and port, including credentials, database and TLS settings. The dashboard override and dashboard session flags do not apply. Use a read-only account on a secure network. The command does not create queues, run handlers, update schedules or consume jobs.

A successful read exits 0 and prints `{ ok: true, queues: [...] }` in JSON mode. Each queue includes its public `alias`, `name` and the following fields. A failed read exits 1 with `ok: false` and an `error` code. The overall deadline defaults to 10 seconds, including module loading. Override it with `--timeout-ms`.

| Field                             | Meaning                                                                                                               |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `latencyMs`                       | Time to read queue metrics after connecting, excluding worker discovery.                                              |
| `workers`                         | Number of Stack workers with a live heartbeat. Zero means none observed. `null` means discovery was unavailable.      |
| `backlog`, `paused`               | Waiting, prioritized and paused job count combined, and the queue-wide pause flag.                                    |
| `counts`                          | Separate `waiting`, `active`, `paused`, `prioritized`, `delayed`, `waitingChildren`, `completed` and `failed` counts. |
| `waitingAgeMs`                    | Age of the next ordinary waiting job, or `null` when unavailable.                                                     |
| `lastCompletedAt`, `lastFailedAt` | Latest retained completion and failure in Unix milliseconds. Either can be `null` after removal or when empty.        |

These observations can change between reads. No job IDs, payloads, worker details or connection strings appear in the report. The command uses `LLEN`, `LRANGE`, `HEXISTS`, `HGET`, `ZCARD`, `ZRANGE` and `ZSCORE` for up to 100 queues. Worker counts additionally use `EVAL_RO`, `TIME` and `ZCOUNT` in the selected database and queue prefix.

From a running [Jobs client](jobs.md), call `await jobs.utilities.health({ timeoutMs: 1000 })`. For an existing native BullMQ queue, import `queueHealth` from `@prinpo/stack/jobs` and call `await queueHealth(queue)`. Both return the metrics above with `ok: true`, or `{ ok: false, error: "timeout" | "unavailable" }`. The default deadline is 2,000 ms. These APIs use the application's existing BullMQ script permissions plus `TIME` and `ZCOUNT`. If discovery is denied, the worker count is `null` and the other queue metrics stay available.

Only consuming Stack workers publish heartbeats. Startup checks, `stack worker --check`, native BullMQ workers and older releases do not register. During a [rolling upgrade](upgrades/0.2.0.md#roll-out-and-verify) the count can be lower than the number of processes handling jobs. For consumers created with `new Worker(...)`, see [migrating native BullMQ workers](upgrades/0.2.0.md#native-bullmq-workers). Successful reads include idle queues, paused queues and queues with zero workers. Apply your own [readiness](readiness.md) policy. For example, an application that needs immediate processing can require `health.ok && !health.paused && health.workers !== null && health.workers > 0`. Monitor backlog and completion times too. Heartbeats alone cannot confirm job progress.

## Start with dev or preview

Set `jobsDashboard` in the application's `stack.config.ts` to launch a private dashboard alongside the app. Each command is opt-in. Omit `preview` for dev only.

```ts
import { defineConfig } from "@prinpo/stack/config";

export default defineConfig({
  jobsDashboard: { dev: true, preview: true },
});
```

**Dev enables actions and shows sensitive payloads by default.** Preview defaults to read-only access with payloads hidden. These defaults follow the command, so `stack preview` stays read-only even when it uses the `development` profile. Set a command to `false` or omit it to disable automatic startup.

An options object also enables the dashboard. Override either permission independently. Omitted permissions keep the command's default. This example allows job changes in dev without exposing inputs, and lets preview inspect payloads without changing jobs.

```ts
import { defineConfig } from "@prinpo/stack/config";

export default defineConfig({
  jobsDashboard: {
    dev: { payloads: false },
    preview: { actions: false, payloads: true },
  },
});
```

Check the effective permissions with `stack doctor` or in the dashboard sidebar. `actions` allows state changes such as pause and retry. `payloads` exposes stored inputs, results, errors and logs without field-level redaction. Editing or cloning an input requires both. Restart the session after changing the configuration.

Stack uses the command's selected profile and runtime mode. The `prod` and `production` profiles always skip automatic startup. Neither `stack start` nor `stack worker` launches a dashboard. The build manifest omits `jobsDashboard`.

Automatic sessions use the conventional source registry even in preview and require local Redis. A dashboard startup failure leaves the application running. For a custom registry or a remote connection, use the separate `stack jobs dashboard` command. It ignores `jobsDashboard` and requires explicit flags for actions and payloads.

The link survives ordinary code edits. Restart the session after changing the queue definitions. A full restart after a server environment change prints a new link. Stopping dev or preview also stops the dashboard.

## Read the overview

The sidebar lists registered queues, worker heartbeats and pending counts. The header shows the selected Redis URI on one line. Scroll the address horizontally to read long hostnames. The CLI masks usernames, passwords and Unix socket paths before sending the URI to the browser. Select a red count to go straight to failed jobs. Pending includes waiting, prioritized and paused jobs. On narrow screens, open the queue menu to see the same list and connection settings. The header switches between system, light and dark themes.

**Job activity** groups retained completions and failures over 15 minutes, one hour or 24 hours. Select a legend item to isolate that outcome. Select a point or use **Inspect jobs by interval** and the previous and next buttons to pin a time window. Select its completed or failed count to browse jobs from that interval. Remove the time filter above the table to see that state across all retained jobs.

Success rate uses completed jobs divided by all retained finishes in the period. Runtime statistics use valid last attempts among the latest 50 finishes. Each statistic shows its sample size. Automatic removal and cleanup can change these numbers. No recorder runs in the background.

**Queue states** shows current totals across all retained jobs, independent of the chart period. The small lines compare up to 30 observations while this tab is open. Each line uses its own scale.

## Inspect deployed schedules

Select **Schedules** to view the first 50 native BullMQ job schedulers in the selected queue's Redis repeat index, ordered by scheduled time. The tab shows the scheduler ID, job name, interval or cron expression, configured time zone, scheduled time in your browser's local zone, iteration and limit where available. A past time can indicate a job awaiting pickup. A worker schedules the next occurrence when it picks up the current job.

This view reads deployed metadata independently of the local definitions. It does not expose scheduler template data or options, even in a payload-enabled session. Keep scheduler IDs and names public. Individual scheduled jobs still follow the session's job payload permissions. IDs over 512 bytes and missing scheduler hashes are skipped. Oversized metadata fields are omitted. If access to the repeat index or its hashes fails, the tab shows unavailable and other views remain usable.

## Identify a worker

Select **Workers** for a sample of the 100 most recent heartbeats in the selected queue. The count includes all live reporters, even when the table is truncated. Each heartbeat includes the worker ID, name, service, version, host, PID, start time, concurrency, active attempts and most recent observed completion and failure times. These last two times follow the worker's own events, including failed attempts that can retry. They survive job removal until that worker disappears. Queue-wide timestamps in `jobs status` come from retained jobs.

Set `STACK_WORKER_SERVICE` to a public service name and `STACK_WORKER_VERSION` to a deployment label such as a short commit ID. The service defaults to `DOCKER_SERVICE_NAME` when available. Worker labels are limited to 100 characters and characters outside `A-Z`, `a-z`, `0-9`, `.`, `_` and `-` become underscores. Anyone with read access to these keys can see this metadata. Job IDs, payloads, results and error messages stay out of heartbeats.

Stack writes one heartbeat every five seconds per consuming worker and queue, using the existing Redis connection. A local pause or graceful drain withdraws the heartbeat. Resume and reconnect trigger a refresh. A queue-wide pause has its own flag and does not stop worker reporting. A crash or blocked event loop can leave a worker visible for up to 15 seconds after its last renewal. Redis supplies the expiry clock. Worker start and attempt times come from the worker host.

History covers up to 30 observations in the current tab. Missing observations during an outage, while viewing a different queue or outside the bounded sample cannot establish that a worker stopped. Pausing updates or hiding the tab stops automatic sampling.

## Inspect a job

1. Select a registered queue. **Workers** shows Stack heartbeats by Redis database, prefix and queue. **Definitions** shows local job names, input validators, allowed phases and selected defaults after merging queue and job policy. A reporting worker can still have a failing handler. Local definitions and concurrency settings may differ from deployed replicas.
2. The visible page refreshes every three seconds. Pause freezes automatic updates. Refresh, navigation and exact lookups can still read new data. The selected queue’s counts, rows, details, events and logs are read atomically. Worker connections and counts for other queues are sampled separately.
3. Filter the current page by name or ID. Select Job, Duration or Enqueued to sort that page. All states samples up to eight jobs from each BullMQ index. Select a count or use the state menu for 25 per page, up to 10,000 per state. Completed and failed jobs are newest first. Other lists follow Redis index order. **Open ID** looks up an exact ID in this queue regardless of filters.
4. Open a row for timestamps, last attempt duration, starts, attempts made, stalls, delay, priority and the latest reported progress. The table compares attempts made with the configured attempt limit. Starts are independent and can exceed this limit after a stall or manual requeue. A completed job can have progress below 100%. The event timeline shows matching events from the latest 100 **queue-wide** stream entries. A phase can repeat or go backwards. Declared phases describe allowed values, never proof that a step ran. Stream trimming, retention, retries and reused IDs can leave incomplete history.
5. To see stored JSON inputs and results, native options, failures, stack traces and BullMQ logs, enable `payloads` or pass `--payloads` to a separate session. This can reveal personal data, secrets and filesystem paths. When payloads are hidden, these fields stay out of browser responses. Keep IDs, worker names, job names and progress phases free of secrets in either mode.

The dashboard shows Redis records, including unrecognized job names. Stored inputs can differ from transformed handler values. A missing job may have expired or been removed by retention policy. The dashboard cannot recover it from application storage. A successful retry may still have a previous attempt error. Redis keeps the current counters and latest timestamps, with no guaranteed per-attempt history.

For example, the full-stack example registers `utilities`. Submit a `formatMessage` job through the existing producer and open its ID to see the `formatting` update. In a backend with that registry and its running producer, use the inferred client.

```ts
import { createJobsClient } from "@prinpo/stack/jobs/client";

import type { queues } from "./jobs";

const jobs = createJobsClient<typeof queues>();
const job = await jobs.utilities.add.formatMessage({ text: "Quarterly report" });
console.log(job.id);
```

BullMQ logs come from explicit calls such as `await job.native?.log("Report ready")` where the native job is available. Stack handler events and `job.logger` use evlog instead. The details panel supplies a local [Stack logs](cli.md) command. For workers with local log persistence, replace the example ID, then check the queue and attempt on matching events.

```sh
bunx --no-install stack logs --where 'jobId=report-2026' --json
```

For remote workers, search the deployed log destination for the queue and job ID. The dashboard never fetches server log files.

## Manage one job

Use a session with actions enabled. The automatic dev dashboard includes both permissions by default. To grant them for a separate session, run the following command.

```bash
bunx --no-install stack jobs dashboard --actions --payloads
```

Open a job and choose **Actions**. Review the queue and profile before confirming. The dashboard only changes jobs recognized by the local registry. Actions require a Redis account with the appropriate BullMQ write and scripting permissions. Keep the read-only account for monitoring. Anyone with local access and the private link can use the enabled actions.

- **Pause job** holds a waiting, prioritized or delayed job. BullMQ has no per-job suspension, so Stack moves it to the delayed index with a reserved due time of January 1, 2099 UTC. This replaces any previous schedule. Open **Delayed** and choose **On hold** to find it. **Resume job** makes it eligible immediately at its existing priority. A queue-wide pause still applies. Native BullMQ promotion can also release a hold.
- **Run now** removes a delay. **Reschedule** sets a new delay of 1 to 525,600 whole minutes from confirmation. For a held job, use **Resume job** instead.
- **Retry job** requeues a failed job with the same ID and resets both attempt counters. Review possible side effects before retrying.
- **Edit input** changes the stored JSON of a waiting, prioritized, delayed, paused or failed job. **Clone job** creates a fresh ID with editable input and local retry, delay, priority and retention defaults. It does not duplicate schedules, parent relationships, deduplication IDs or execution history. Both operations require visible payloads, check the local schema and accept up to 64 KiB of input.

A running handler cannot be paused or edited. Changes can race with workers and other operators. If the job changed since you opened it, refresh and review its current state and input. After an uncertain response, check the queue before trying again, especially when cloning.

## Connect to a remote deployment

Keep the dashboard on your workstation. Use a matching application checkout, a dedicated read-only Redis ACL user and an authorized network path. Set the profile explicitly. The standalone `stack jobs dashboard` command uses `--env`, then `APP_ENV`, then `development`. Local mode uses `NODE_ENV=development`. **--remote** selects `NODE_ENV=production` like `stack worker`, including for staging profiles. The command requires it for non-development profiles, non-local Redis hosts and the dashboard connection override. The HTTP listener stays on loopback.

For a registry already set up to read observer credentials and a TLS URL, run the following command.

```sh
bunx --no-install stack jobs dashboard --env staging --remote
```

Alternatively, set `STACK_JOBS_DASHBOARD_REDIS_URL` in the CLI process environment from your secret manager. It replaces only the Redis connection. The registry still supplies the queue names and prefix. The complete server schema must validate. Use a dedicated checkout with safe local values for unrelated settings. Check the profile, transport, database and payload visibility in the queue sidebar before inspecting data.

For example, with a Redis endpoint reachable securely from a bastion, forward a private loopback port. In this example Redis listens on the bastion's loopback interface.

```sh
ssh -N -L 127.0.0.1:16379:127.0.0.1:6379 ops@bastion.example
```

In a second terminal, inject the observer URL for the forwarded port through a secret manager or a hidden prompt. This Bash example keeps the URL out of command history. Enter a URL of the form `redis://observer:<encoded-password>@127.0.0.1:16379/0`.

```bash
read -rsp "Observer Redis URL: " STACK_JOBS_DASHBOARD_REDIS_URL
export STACK_JOBS_DASHBOARD_REDIS_URL
bunx --no-install stack jobs dashboard --env production --remote
unset STACK_JOBS_DASHBOARD_REDIS_URL
```

Direct remote connections require `rediss://` with certificate verification. Never forward the dashboard port or serve it through a public proxy. The browser receives a random session token in the URL fragment. It removes the fragment, retains the token in tab session storage for reloads and authenticates snapshot requests. Redis credentials stay in the CLI. Anyone with the link and local access can view the session until shutdown.

## Access and limits

- Use the Jobs Block's Redis 7.2+ layout with plain URL or host/port options, including the correct database. For custom clients, supply a separate observer URL. Redis Cluster and other BullMQ backends are outside this tool's scope.
- For a read-only session, limit the observer to the relevant queue key patterns, such as `~app:production:utilities:*`. Allow `EVAL_RO`, `TYPE`, `HEXISTS`, `HSTRLEN`, `HGET`, `LLEN`, `LRANGE`, `LPOS`, `ZCARD`, `ZRANGE`, `ZREVRANGE`, `ZSCORE` and `XREVRANGE`, plus connection commands such as `PING` and `SELECT` as needed. Read-only inspection requires no writable scripting or keyspace scans. [Job actions](jobs-dashboard.md#manage-one-job) need additional write and scripting permissions.
- Allow `ZCOUNT` to chart retained completions and failures and filter jobs on hold. Without it, the chart and worker counts are unavailable. Job inspection remains available. Each chart uses 30 equal intervals ending at the CLI snapshot time. Cleanup, automatic removal and retries can change past counts. Median and p95 use valid last-attempt durations from the latest 50 retained finishes across both outcomes in the selected range. A missing start time excludes a job from duration calculations.
- Waiting age uses the original enqueue time of the job at the tail of the ordinary wait list. This is the next ordinary waiting job, which can differ from the oldest job under LIFO. The age can include prior attempts and delays. It excludes prioritized and paused lists.
- Worker counts need read access to `<prefix>:<queue>:stack:workers` with `EVAL_RO`, `TIME` and `ZCOUNT`. To inspect identities, also grant access to `<prefix>:<queue>:stack:beats` and allow `ZREVRANGEBYSCORE`, `HSTRLEN` and `HGET`. No observer needs `CLIENT LIST`, `CLIENT INFO`, `INFO` or a keyspace scan. If discovery is unavailable, the rest of the dashboard remains usable.
- Workers need their ordinary BullMQ permissions, including the default startup version check using `INFO`. Heartbeat scripts use `TIME`, `ZRANGEBYSCORE`, `ZREM`, `HDEL`, `HSET`, `PEXPIRE` and `ZADD` on these two keys. Publication failures go to the worker error reporter and do not stop processing. If writes fail, a reader with working permissions can see zero reporters. Confirm a known worker appears before relying on counts.
- Each snapshot has a five-second timeout. At most three requests run concurrently. Use a smaller registry for more than 100 queues. Job IDs over 512 bytes are skipped. Exact lookup checks the first 10,000 positions of each list, so deeper jobs can show an unknown state. Job summaries and stored options cap each field at 4 KiB, payload fields at 64 KiB, and BullMQ logs at the last 40 lines of up to 4 KiB each. Oversized values are omitted.
- If the snapshot is unavailable, check the selected profile, Redis URL, TLS, tunnel, key prefix and read permissions. If a link expires, use the latest full terminal link. Never paste connection secrets into CLI arguments or a browser.
