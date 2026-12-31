---
title: Jobs dashboard
description: Inspect BullMQ queues, worker connections, job progress and retained results from a private local Stack CLI session.
type: workflow
topics: [jobs, dashboard, queues, workers, redis, observability, production]
related:
  title: Related
  links: [jobs.md, cli.md, logger.md, env.md, production.md]
---

# Jobs dashboard

Run this from the source application root in a second terminal alongside `stack dev`. The dashboard needs Redis. The application and worker can be offline.

```sh
bunx --no-install stack jobs dashboard
```

Open the **full private link** in the terminal. Keep it out of tickets, recordings and shared logs. The CLI starts a separate read-only HTTP server on `127.0.0.1` with an automatically selected port. Use `--port 4310` for a fixed port. Stop it with Ctrl+C and close the tab. Neither the application nor the deployed standalone directory serves this UI.

Stack loads the server environment and imports the named `jobs` export from `src/server/jobs.ts` or `src/server/jobs/index.ts`, in that order. Use the same [registry as the worker](jobs.md#queue-registry-and-worker-entry). For another layout, pass the path to the definitions module.

```sh
bunx --no-install stack jobs dashboard --registry ./src/background/registry.ts
```

**Only import trusted, side-effect-free definitions.** The CLI evaluates local application modules and the server schema, including any configured providers. Keep initialization in `defineJobContext` or the worker entry. During inspection Stack blocks server and frontend startup, production migrations, worker startup, Jobs runtimes and its default BullMQ connection factory. This cannot sandbox arbitrary top-level application code, custom drivers or unrelated network calls. Never supply the worker or server entry. The CLI starts no Compose services, lifecycle scripts, migrations, worker handlers or job consumers. Restart after editing definitions or changing configuration.

## Inspect a job

1. Select a registered queue. **Workers** shows matching BullMQ connections by Redis database, prefix and queue. **Definitions** shows local job names, input validators, allowed phases and selected defaults after merging queue and job policy. A connected worker can still be unhealthy. Local definitions and concurrency settings may differ from deployed replicas.
2. Watch counts and the last 30 samples of retained jobs in this tab. The visible page refreshes every three seconds. Pause freezes automatic updates. Refresh, navigation and exact lookups can still read new data. The selected queue’s counts, rows, details, events and logs are read atomically. Worker connections and counts for other queues are sampled separately.
3. Filter the current page by name or ID. All states samples up to eight jobs from each BullMQ index. Select a count or use the state menu for 25 per page, up to 10,000 per state. Completed and failed jobs are newest first. Other lists follow Redis index order. **Open ID** looks up an exact ID in this queue regardless of filters.
4. Open a row for timestamps, last attempt duration, starts, attempts made, stalls, delay, priority and the latest reported progress. The table compares attempts made with the configured attempt limit. Starts are independent and can exceed this limit after a stall or manual requeue. A completed job can have progress below 100%. The event timeline shows matching events from the latest 100 **queue-wide** stream entries. A phase can repeat or go backwards. Declared phases describe allowed values, never proof that a step ran. Stream trimming, retention, retries and reused IDs can leave incomplete history.
5. For a trusted private session, restart with `--payloads` to see stored JSON inputs and results, native options, failures, stack traces and BullMQ logs. This can reveal personal data, secrets and filesystem paths. There is no field-level redaction in this mode. With the default settings, these fields stay out of browser responses. Keep metadata such as IDs, worker names, job names and progress phases free of secrets in either mode.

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

## Connect to a remote deployment

Keep the dashboard on your workstation. Use a matching application checkout, a dedicated read-only Redis ACL user and an authorized network path. Set the profile explicitly. The CLI uses `--env`, then `APP_ENV`, then `development`. Local mode uses `NODE_ENV=development`. **--remote** selects `NODE_ENV=production` like `stack worker`, including for staging profiles. It is required for non-development profiles, non-local Redis hosts and the dashboard connection override. The HTTP listener stays on loopback.

For a registry already set up to read observer credentials and a TLS URL, run the following command.

```sh
bunx --no-install stack jobs dashboard --env staging --remote
```

Alternatively, set `STACK_JOBS_DASHBOARD_REDIS_URL` in the CLI process environment from your secret manager. It replaces only the Redis connection. The registry still supplies the queue names and prefix. The complete server schema must validate. Use a dedicated checkout with safe local values for unrelated settings. Check the profile, transport, database and payload visibility in the header before inspecting data.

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
- Limit the observer to the relevant queue key patterns, such as `~app:production:utilities:*`. Allow `EVAL_RO`, `TYPE`, `HEXISTS`, `HSTRLEN`, `HGET`, `LLEN`, `LRANGE`, `LPOS`, `ZCARD`, `ZRANGE`, `ZREVRANGE`, `ZSCORE` and `XREVRANGE`, plus connection commands such as `PING` and `SELECT` as needed. No writable scripting or keyspace scan permissions are needed.
- Worker discovery also uses `INFO clients` and `CLIENT LIST`. Both can reveal server-wide metadata to that Redis account. Omit these privileges when inappropriate. Discovery shows unavailable if access is denied or the server reports over 1,000 connected clients. Other views still work.
- Each snapshot has a five-second timeout. At most three requests run concurrently. Use a smaller registry for more than 100 queues. Job IDs over 512 bytes are skipped. Exact lookup checks the first 10,000 positions of each list, so deeper jobs can show an unknown state. Job summaries and stored options cap each field at 4 KiB, payload fields at 64 KiB, and BullMQ logs at the last 40 lines of up to 4 KiB each. Oversized values are omitted.
- If the snapshot is unavailable, check the selected profile, Redis URL, TLS, tunnel, key prefix and read permissions. If a link expires, use the latest full terminal link. Never paste connection secrets into CLI arguments or a browser.
