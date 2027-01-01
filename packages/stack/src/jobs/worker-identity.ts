import type { IRedisClient, Worker } from "bullmq";
import type { z } from "zod";

import { hostname } from "node:os";

import { beforeDeadline } from "./deadline";
import { type beat, clock, count, interval, keys, lifetime } from "./worker-protocol";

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
