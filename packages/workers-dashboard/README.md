# @prinpo/workers-dashboard

Inspect BullMQ queues without loading an application, a job registry or a worker. The Bun executable and Docker image serve the same read-only dashboard. A native BullMQ application needs no Stack dependency or code change. Stack workers can also report their presence through expiring Redis heartbeats.

For a local Stack session with a trusted registry, use `stack jobs dashboard` instead. That CLI has separate permissions for actions and sensitive payloads. Keep its private link on your workstation.

## Start the executable

Use Bun 1.5.0 or later. Install the local versioned tarball built below. No React peers, separate Stack installation or postinstall scripts are needed.

```sh
bun add ./prinpo-workers-dashboard-0.1.0.tgz
export WORKERS_QUEUES='mail:native,reports:stack,images'
export WORKERS_REDIS_URL_FILE=/run/secrets/observer-url
bunx --no-install workers-dashboard
```

Open `http://127.0.0.1:7085/`. Anyone who can reach the listener can read queue metadata. Use a dedicated machine or account and a trusted working directory. Supply configuration through the process environment. Restart after changing secrets or queue settings.

| Setting                         | Meaning                                                                                                                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `WORKERS_QUEUES`                | Required comma-separated allowlist of 1–100 unique BullMQ queue names, each up to 512 bytes. Comma and colon are reserved. Optional suffixes select telemetry as described below.                |
| `WORKERS_REDIS_URL_FILE`        | Path to a file containing one Redis URL, optionally followed by a newline. Grant the runtime user read access.                                                                                   |
| `WORKERS_REDIS_URL`             | Direct alternative to the file. Set exactly one. Use `rediss://observer:<encoded-password>@redis.internal:6379/3` for TLS and database 3. The default database is 0. Percent-encode credentials. |
| `WORKERS_PREFIX`                | BullMQ prefix shared by the queues. Defaults to `bull`.                                                                                                                                          |
| `WORKERS_ALLOW_PLAINTEXT_REDIS` | Only `true` permits `redis://` outside loopback. Use only on a trusted isolated network. Prefer verified TLS.                                                                                    |
| `WORKERS_HOST`                  | Defaults to `127.0.0.1`. Set `0.0.0.0` only behind a private network boundary with an explicit origin.                                                                                           |
| `WORKERS_PORT`                  | Fixed port from 1 to 65535. Defaults to 7085.                                                                                                                                                    |
| `WORKERS_ORIGIN`                | External HTTPS origin like `https://workers.example.com`, served at the root path. Loopback HTTP is allowed. Defaults to the loopback listener origin.                                           |

## Protect a private deployment

There is **no built-in authentication, authorization, audit log or persistent history**. Put an authenticating reverse proxy such as Basic auth over HTTPS or Cloudflare Access in front of every route, including assets, `/snapshot` and `/ready`. Restrict upstream connectivity to that proxy and trusted health probes. Prevent direct ingress and use a dedicated origin. Host and browser origin checks cannot authenticate an arbitrary HTTP client.

Preserve the external `Host`, `Origin` and Fetch Metadata headers. The service ignores forwarded host headers. It checks Host against the configured origin, rejects mismatched origins and cross-site or same-site subresource requests, and grants no CORS access. The browser uses same-origin requests, leaves proxy cookies and Authorization alone and ignores URL fragments. Disable shared caching and redact URL parameters containing job IDs in proxy logs.

Example with an existing private Docker network shared by the proxy and Redis, and a mounted secret readable by the image's `bun` user. Route the proxy to `http://workers:7085` and preserve `Host: workers.example.com`. This example publishes no host port.

```sh
docker run --name workers --network dashboard-private --read-only --cap-drop=ALL \
  --mount type=bind,src=/run/secrets/observer-url,dst=/run/secrets/observer-url,readonly \
  -e WORKERS_HOST=0.0.0.0 -e WORKERS_ORIGIN=https://workers.example.com \
  -e WORKERS_REDIS_URL_FILE=/run/secrets/observer-url \
  -e WORKERS_QUEUES=mail:native,reports:stack,images \
  prinpo/workers-dashboard:0.1.0
```

`GET /ready` returns 204 when the configured Redis user can run a read-only list length check on the first queue, or 503 if that fails. It has a separate, coalesced read budget. A successful probe does not establish access to every queue, worker presence or processing health. The image probes with the configured Host. SIGTERM and SIGINT stop accepting requests and allow up to six seconds to drain.

## Redis permissions

Use a dedicated read-only Redis ACL account. The following ACL file example covers the three queues above on Redis 7.2. Replace the password placeholder through your secret manager. Adjust the literal key patterns for the prefix and queue names, escaping Redis glob characters. Omit `+select` if you only use the default database and the client does not select one.

```text
user observer reset on >REPLACE_WITH_RANDOM_PASSWORD ~bull:mail:* ~bull:reports:* ~bull:images:* +select +eval_ro +llen +lrange +lpos +zcard +zrange +zrevrange +zscore +zcount +type +hexists +hstrlen +hget +xrevrange +time +zrevrangebyscore
```

No write commands, `EVAL`, `KEYS`, scans, `INFO` or `CLIENT` access are needed. Redis key permissions are broader than the UI projection. A holder of the Redis secret can read sensitive fields on matching keys, and ACL key patterns apply across databases. Isolate unrelated workloads and restrict secret access. The observer targets a single Redis endpoint with the BullMQ 6 Redis layout. Redis Cluster and Sentinel discovery are unsupported.

## Interpret the display

- `mail:native` skips heartbeat discovery. Worker count stays unknown. Inspect pending work, active jobs and retained outcomes.
- `images` or `images:mixed` shows any live Stack heartbeats as a subset. Without reports, the fleet size is unknown. A missing heartbeat cannot establish that native workers are down.
- `reports:stack` assumes Stack consumers. A successful empty heartbeat read gives zero reporting workers. Denied reads give unknown. Stack phases and the CLI's hold convention apply only to these queues. The server-only `@prinpo/stack/jobs/observer` reader uses Redis time and projects up to 100 recent identities for the selected queue.

Treat queue and job names, IDs, schedule metadata, Stack phase names and worker labels, hosts, PIDs and versions as visible to operators. Progress shows percentages, other numbers and booleans. Arbitrary strings and object fields stay hidden. The API omits inputs, return values, failure messages, traces, raw options, logs and schedule templates. There is no action endpoint.

The browser polls every three seconds while live and retains 30 observations in the tab. Changes to queue order, prefix, Redis location or database invalidate the view. Each snapshot uses at most five seconds, with three simultaneous snapshots per process. Pages contain 25 jobs up to the first 10,000 per state. The overview samples eight per state. Exact lookups check at most 10,000 list positions, so deeper jobs can have unknown state. The selected job's timeline uses the latest 100 queue events. The view reads up to 50 schedules and samples duration from up to 50 recent finishes. Retention and cleanup affect these observations.

## Build and validate version 0.1.0 locally

From the repository root with Bun 1.5.0 and Docker available, run the following. The Stack package version is independent. The Stack smoke test packs a local test version and starts its installed CLI without React.

```sh
bun install --frozen-lockfile
bun run dashboard:build
bun run test
bun --bun vp check
bun run test:integration
bun run test:smoke
cd packages/workers-dashboard
bun run archive 0.1.0
docker build --build-arg VERSION=0.1.0 -t prinpo/workers-dashboard:0.1.0 .
bun run validate 0.1.0
```

The archive command builds from the workspace's public Stack APIs, bundles the Bun server and browser with third-party notices and strips development dependencies. Docker consumes that exact tarball. Validation installs it outside the repository, compares image files with the installation and runs both against a disposable Redis 7.2 instance, an isolated BullMQ 6.9.11 producer and a live Stack worker. It checks ACLs, payload hiding, proxy requests, readiness, nonroot operation and shutdown. None of these commands publishes an artifact.
