import type { IRedisClient, Worker } from "bullmq";
import type { RedisClient } from "bun";

import { hostname } from "node:os";
import { z } from "zod";

import { beforeDeadline } from "./deadline";

// One sorted set and one hash per queue. Redis 7.2 has no hash field expiry.
// Use the Redis clock both ways so a skewed observer cannot revive a worker.
const interval = 5000;
const lifetime = 3 * interval;
const keys = (base: string) => [base + "stack:workers", base + "stack:beats"];
const clock = `
local t = redis.call("TIME")
local now = t[1] * 1000 + math.floor(t[2] / 1000)
`;
const publish = `
if not ARGV[2] then
  redis.call("ZREM", KEYS[1], ARGV[1])
  return redis.call("HDEL", KEYS[2], ARGV[1])
end
-- A denied PEXPIRE after HSET would leave persistent metadata. Redis
-- scripts serialize operations but do not roll them back on ACL errors.
for _, key in ipairs(KEYS) do
  if not redis.acl_check_cmd("PEXPIRE", key, "${lifetime}") then
    return redis.error_reply("Worker heartbeat requires expiry permission")
  end
end
${clock}
local stale = redis.call("ZRANGEBYSCORE", KEYS[1], "-inf", now, "LIMIT", 0, 64)
if #stale > 0 then
  redis.call("ZREM", KEYS[1], unpack(stale))
  redis.call("HDEL", KEYS[2], unpack(stale))
end
redis.call("HSET", KEYS[2], ARGV[1], ARGV[2])
redis.call("PEXPIRE", KEYS[2], ${lifetime})
redis.call("ZADD", KEYS[1], now + ${lifetime}, ARGV[1])
return redis.call("PEXPIRE", KEYS[1], ${lifetime})
`;
const count = `${clock}
local min = "(" .. now
local total = redis.call("ZCOUNT", KEYS[1], min, "+inf")
`;
const inspect = `${count}
local result = {total}
if KEYS[2] then
  local entries = redis.call("ZREVRANGEBYSCORE", KEYS[1], "+inf", min, "WITHSCORES", "LIMIT", 0, 100)
  for i = 1, #entries, 2 do
    local id = entries[i]
    if #id == 36 and redis.call("HSTRLEN", KEYS[2], id) <= 2048 then
      table.insert(result, {id, now + ${lifetime} - entries[i+1], redis.call("HGET", KEYS[2], id)})
    end
  end
end
return result
`;

const label = z.string().max(100);
const natural = z.int().nonnegative();
const beat = z.object({
  name: label,
  identity: z.object({
    id: z.uuid(),
    started: natural,
    host: label,
    pid: natural,
    service: label,
    version: label,
    concurrency: natural,
  }),
  active: natural,
  lastCompletedAt: natural.nullable(),
  lastFailedAt: natural.nullable(),
});

// Observer accounts never need write scripting, key scans or client inspection.
// Project only known fields, even if a different publisher shares the key prefix.
export async function readWorkerLeases(client: RedisClient, base: string, details = false) {
  try {
    const [index, snapshots] = keys(base);
    // A read-only operator may have permission to count workers but not
    // inspect hosts or labels. Preserve the count when details are denied.
    const read = (...names: string[]): Promise<[number, ...[string, number, string][]]> =>
      client.send("EVAL_RO", [inspect, String(names.length), ...names]);
    const [total, ...rows] = details
      ? await read(index, snapshots).catch(() => read(index))
      : await read(index);
    const workers = rows.flatMap(([id, ageMs, value]) => {
      try {
        const worker = beat.parse(JSON.parse(value));
        return worker.identity.id === id ? [{ ...worker, ageMs }] : [];
      } catch {
        return [];
      }
    });
    return { count: total, workers };
  } catch {
    return null;
  }
}

const readers = new WeakSet<IRedisClient>();
export async function countWorkers(client: IRedisClient, base: string): Promise<number | null> {
  try {
    if (!readers.has(client)) {
      client.defineCommand("stackWorkerCount", {
        numberOfKeys: 1,
        lua: count + "return total",
        readOnly: true,
      });
      readers.add(client);
    }
    const result = await client.runCommand("stackWorkerCount", [keys(base)[0]]);
    return Number.isSafeInteger(result) ? result : null;
  } catch {
    return null;
  }
}

// Never queue overlapping renewals during Redis outages. A transition that
// races a renewal is applied after it, so a late reply cannot undo a pause.
export function observeWorker(
  worker: Worker,
  active: () => number,
  report: (error: Error) => void,
) {
  const clean = (value = "") => value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100);
  const identity = {
    id: worker.id,
    started: Date.now(),
    host: clean(hostname()),
    pid: process.pid,
    service: clean(process.env.STACK_WORKER_SERVICE ?? process.env.DOCKER_SERVICE_NAME),
    version: clean(process.env.STACK_WORKER_VERSION),
  };
  const names = keys(worker.toKey(""));
  let lastCompletedAt: number | null = null;
  let lastFailedAt: number | null = null;
  let stopped = false;
  let failed = false;
  let pending: Promise<void> | undefined;
  let dirty = false;
  let connection: IRedisClient | undefined;
  let blocking: IRedisClient | undefined;

  async function write() {
    const backend = worker.getBackend();
    const [client, receiver] = await Promise.all([backend.client, backend.blockingClient]);
    if (client !== connection) {
      client.defineCommand("stackWorkerBeat", { numberOfKeys: 2, lua: publish });
      connection?.off("ready", refresh);
      connection = client;
      if (!stopped) client.on("ready", refresh);
    }
    if (blocking !== receiver) {
      blocking?.off("ready", refresh).off("close", refresh);
      blocking = receiver;
      if (!stopped) blocking?.on("ready", refresh).on("close", refresh);
    }
    if (client.status !== "ready") return;
    const args = [...names, worker.id];
    if (!stopped && worker.isRunning() && !worker.isPaused() && receiver?.status === "ready") {
      const snapshot: z.input<typeof beat> = {
        name: clean(worker.opts.name),
        identity: { ...identity, concurrency: worker.concurrency },
        active: active(),
        lastCompletedAt,
        lastFailedAt,
      };
      args.push(JSON.stringify(snapshot));
    }
    await client.runCommand("stackWorkerBeat", args);
  }

  function refresh() {
    if (pending) {
      dirty = true;
      return pending;
    }
    pending = (async () => {
      do {
        dirty = false;
        try {
          await write();
          failed = false;
        } catch {
          if (!failed && !stopped)
            report(
              new Error("Jobs worker heartbeat failed. Check Redis permissions and connectivity."),
            );
          failed = true;
        }
      } while (dirty);
    })().finally(() => {
      pending = undefined;
    });
    return pending;
  }
  worker.on("completed", () => {
    lastCompletedAt = Date.now();
  });
  worker.on("failed", () => {
    lastFailedAt = Date.now();
  });
  worker.on("paused", refresh);
  worker.on("resumed", refresh);
  const timer = setInterval(() => {
    if (!pending) void refresh();
  }, interval);
  timer.unref();
  void refresh();
  return async () => {
    stopped = true;
    clearInterval(timer);
    worker.off("paused", refresh);
    worker.off("resumed", refresh);
    await beforeDeadline(refresh(), Date.now() + 250, "heartbeat removal").catch(() => {});
    connection?.off("ready", refresh);
    blocking?.off("ready", refresh).off("close", refresh);
  };
}
