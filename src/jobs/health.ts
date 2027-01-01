import type { IRedisClient, Queue } from "bullmq";

import { duration } from "../timeouts";
import { JobsTimeoutError, beforeDeadline } from "./deadline";
import { countWorkers } from "./worker-identity";

// Common read-only subset of the BullMQ adapter and Bun's native Redis client.
// Avoid Queue getters that can load full job hashes or run mutating scripts.
type Reader = Pick<IRedisClient, "llen" | "zcard" | "lrange" | "hget"> & {
  hexists(key: string, field: string): Promise<boolean | number>;
  zrange(key: string, start: number, stop: number): Promise<string[]>;
  zscore(key: string, member: string): Promise<string | number | null>;
};

function timestamp(value: unknown) {
  const ms = Number(value);
  return Number.isSafeInteger(ms) && ms > 0 && ms <= 8640000000000000 ? ms : null;
}

export async function queueMetrics(client: Reader, base: string) {
  const start = performance.now();
  async function waitingSince() {
    const [id] = await client.lrange(base + "wait", -1, -1);
    return id && id.length <= 512 ? timestamp(await client.hget(base + id, "timestamp")) : null;
  }
  async function lastFinish(key: string) {
    const [id] = await client.zrange(key, -1, -1);
    return id && id.length <= 512 ? timestamp(await client.zscore(key, id)) : null;
  }
  const [
    waiting,
    active,
    paused,
    prioritized,
    delayed,
    waitingChildren,
    completed,
    failed,
    isPaused,
    next,
    lastCompletedAt,
    lastFailedAt,
  ] = await Promise.all([
    client.llen(base + "wait"),
    client.llen(base + "active"),
    client.llen(base + "paused"),
    client.zcard(base + "prioritized"),
    client.zcard(base + "delayed"),
    client.zcard(base + "waiting-children"),
    client.zcard(base + "completed"),
    client.zcard(base + "failed"),
    client.hexists(base + "meta", "paused"),
    waitingSince(),
    lastFinish(base + "completed"),
    lastFinish(base + "failed"),
  ]);
  return {
    latencyMs: Math.ceil(performance.now() - start),
    counts: { waiting, active, paused, prioritized, delayed, waitingChildren, completed, failed },
    backlog: waiting + paused + prioritized,
    paused: !!isPaused,
    waitingAgeMs: next === null ? null : Math.max(0, Date.now() - next),
    lastCompletedAt,
    lastFailedAt,
  };
}

async function sample(queue: Queue) {
  const client = await queue.getBackend().client;
  const [metrics, workers] = await Promise.all([
    queueMetrics(client, queue.toKey("")),
    countWorkers(client, queue.toKey("")),
  ]);
  return { ok: true as const, ...metrics, workers };
}

// Repeated probes during an outage must not accumulate Redis operations.
const pending = new WeakMap<Queue, ReturnType<typeof sample>>();

export async function queueHealth(queue: Queue, options: { timeoutMs?: number } = {}) {
  const timeoutMs = duration(options.timeoutMs ?? 2000, "timeoutMs");
  const deadline = Date.now() + timeoutMs;
  let reading = pending.get(queue);
  if (!reading) {
    reading = sample(queue).finally(() => pending.delete(queue));
    pending.set(queue, reading);
  }
  try {
    return await beforeDeadline(reading, deadline, "health");
  } catch (error) {
    return {
      ok: false as const,
      error: error instanceof JobsTimeoutError ? ("timeout" as const) : ("unavailable" as const),
    };
  }
}

export type QueueHealth = Awaited<ReturnType<typeof queueHealth>>;
