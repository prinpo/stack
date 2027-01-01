import type { JobsOptions, QueueDefinitions } from "@prinpo/stack/jobs";

import { submissionOptions } from "../../../jobs/definitions";

// Registry metadata is always visible. Never serialize the schema, connection,
// handler, arbitrary native options or the application module namespace.
function policy(options: JobsOptions) {
  const { attempts, delay, priority, removeOnComplete, removeOnFail, backoff } = options;
  function retention(value: JobsOptions["removeOnComplete"]) {
    if (!value || typeof value !== "object") return value;
    return "age" in value
      ? { age: value.age, count: value.count, limit: value.limit }
      : { count: value.count };
  }
  return {
    attempts,
    delay,
    priority,
    removeOnComplete: retention(removeOnComplete),
    removeOnFail: retention(removeOnFail),
    backoff:
      backoff && typeof backoff === "object"
        ? { type: backoff.type, delay: backoff.delay, jitter: backoff.jitter }
        : backoff,
  };
}

export function describeQueues(queues: QueueDefinitions) {
  const entries = Object.entries(queues);
  if (entries.length > 100) throw new Error("Use a smaller --registry (up to 100 queues).");
  return entries.map(([alias, queue]) => {
    if (!queue?.name || queue.name.includes(":") || !queue.jobs)
      throw new Error("Invalid queue registry. Use defineQueue for each queue.");
    return {
      alias,
      telemetry: "stack" as const,
      name: queue.name,
      concurrency: queue.worker?.concurrency ?? 1,
      execution: queue.worker?.sandbox ?? "inline",
      definitions: Object.entries(queue.jobs).map(([name, job]) => ({
        name,
        vendor: job.input["~standard"].vendor,
        phases: job.phases ?? ["processing"],
        defaults: policy(submissionOptions(queue, job)),
      })),
    };
  });
}
