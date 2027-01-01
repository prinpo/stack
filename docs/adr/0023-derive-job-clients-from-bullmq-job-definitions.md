# Derive job clients from BullMQ job definitions

Derive typed producers from each job's Standard Schema input and handler result. Compose named BullMQ queues explicitly. Definitions open no connections. Applications supply connection settings and retry, deduplication and retention policies. Producers connect directly to Redis. Register the optional Elysia plugin once in the shared setup and wait for readiness before serving HTTP.

Validate serialized input before enqueueing and store it unchanged. Validate again at execution because queued data can outlive a deployment. Handlers and matching reads receive transformed data. Keep validators side-effect free. Unknown jobs and invalid worker inputs fail permanently.

- `add` applies queue defaults, job defaults, then call overrides. `run` waits through retries within a required timeout. Timing out does not cancel work.
- `getJob` narrows by name. Missing or mismatched jobs return `undefined`. Malformed matching data rejects.
- Progress starts at `processing`, 0%. Enforce declared phases on updates and allow decimals from 0 to 100, including decreases.

Bound producer waits, retain worker reconnection and drain for `JOBS_SHUTDOWN_TIMEOUT_MS` (default 30000, zero skips draining). See [independent workers](0024-run-independent-workers-with-native-json-results.md).

Support recurring work through typed queue declarations backed by native BullMQ Job Schedulers. The job name selects its schema input. Validate the serialized template and interval or cron/timezone before registration. Each consuming replica upserts by stable queue-local ID after successful preflight and setup, before consumption. Producers and worker checks leave schedules unchanged. Remove only explicitly retired IDs so a partial registry cannot delete other applications' schedules. Keep application handlers idempotent and coordinate conflicting revisions during rollout. Scheduler cadence depends on workers starting jobs and does not guarantee delivery of every elapsed tick.

Bulk helpers and typed flows remain deferred. For flows, validate declared child kinds, infer their result union and preserve child-before-parent execution. Default to `failParentOnFailure` without cancelling siblings.
