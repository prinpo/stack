import { Job, Queue, createBunRedisClient } from "@prinpo/stack/jobs";

import type { Action } from "../../../generated/dashboard/validation";
import type { DashboardStore } from "./store";

import { available } from "../../../generated/dashboard/operations";
import { holdScore, holdUntil } from "../../../generated/dashboard/queries";
import { connect, readRedis } from "../../../generated/dashboard/store";
import { submissionOptions } from "../../../jobs/definitions";
import { validateInput } from "../../../jobs/validation";

// Verify just the selected job without fetching payloads, logs or other queues.
// Native BullMQ operations check their own source state again when they run.
const verify = `
local key, source, delayed, events = unpack(KEYS)
local id, name, created, state, operation, version, held = unpack(ARGV)
if redis.call("HGET", key, "name") ~= name or redis.call("HGET", key, "timestamp") ~= created then return 0 end
local list = state == "wait" or state == "paused" or state == "active"
if list then
  if not redis.call("LPOS", source, id, "MAXLEN", 10000) then return 0 end
elseif not redis.call("ZSCORE", source, id) then return 0 end
local onHold = state == "delayed" and tonumber(redis.call("ZSCORE", delayed, id)) == ${holdScore}
if onHold ~= (held == "true") then return 0 end
if operation == "edit" or operation == "clone" then
  local size = redis.call("HSTRLEN", key, "data")
  if size == 0 or size > 65536 or redis.sha1hex(redis.call("HGET", key, "data")) ~= version then return 0 end
end
`;

// BullMQ has no conditional updateData or per-job pause. Check and write atomically.
const update =
  verify +
  `
local input, now = ARGV[8], ARGV[9]
if operation == "edit" then
  redis.call("HSET", key, "data", input)
  return 1
end
if operation ~= "pause" or onHold then return 0 end
local remove = list and "LREM" or "ZREM"
if not redis.acl_check_cmd("HSET", key, "delay", "0") or
   not redis.acl_check_cmd("XADD", events, "*", "event", "delayed") or
   (list and not redis.acl_check_cmd("LREM", source, 1, id)) or
   (not list and not redis.acl_check_cmd("ZREM", source, id)) then return -1 end
redis.call("ZADD", delayed, "${holdScore}", id)
if list then redis.call(remove, source, 1, id)
elseif source ~= delayed then redis.call(remove, source, id) end
redis.call("HSET", key, "delay", ${holdUntil} - tonumber(now))
redis.call("XADD", events, "*", "event", "delayed", "jobId", id, "delay", "${holdUntil}")
return 1
`;

export async function changeJob(store: DashboardStore, payloads: boolean, body: Action) {
  const { queue, id, name, created, state, held, operation, input, version, minutes } = body;
  const { queues, prefix, registry, target } = store;
  if (!registry[queue]) return 400;
  const definition = queues[registry[queue].alias];
  if (!Object.hasOwn(definition.jobs, name)) return 403;
  const writingInput = operation === "edit" || operation === "clone";
  if (writingInput && !payloads) return 403;
  if (!available(body, payloads && !!version).includes(operation)) return 409;
  const base = prefix + ":" + definition.name + ":";
  const args = [
    "4",
    base + id,
    base + state,
    base + "delayed",
    base + "events",
    id,
    name,
    String(created),
    state,
    operation,
    version ?? "",
    String(held),
  ];
  if (operation !== "pause") {
    const matches = await readRedis(store, (client) =>
      client.send("EVAL_RO", [verify + "return 1", ...args]),
    );
    if (matches !== 1) return 409;
  }
  let data: unknown;
  if (writingInput) {
    if (input === undefined) return 400;
    try {
      data = JSON.parse(input);
      if (Buffer.byteLength(JSON.stringify(data)) > 65536) return 413;
      await validateInput(definition.jobs[name], data, name);
    } catch {
      return 422;
    }
  }
  // The lazy BullMQ adapter must own the first connection attempt.
  const raw = connect(target);
  try {
    if (operation === "edit" || operation === "pause") {
      const changed = await raw.send("EVAL", [
        update,
        ...args,
        JSON.stringify(data) ?? "",
        String(Date.now()),
      ]);
      if (changed !== 1) return changed === -1 ? 403 : 409;
      return { id };
    }
    // A caller-owned connection keeps the registry startup guard intact.
    const connection = createBunRedisClient(raw, { lazyConnect: true });
    const native = new Queue(definition.name, { prefix, connection, skipMetasUpdate: true });
    native.on("error", () => {});
    try {
      await native.waitUntilReady();
      if (operation === "clone") {
        const { attempts, backoff, priority, delay, removeOnComplete, removeOnFail, lifo } =
          submissionOptions(definition, definition.jobs[name]);
        const clone = await native.add(name, data, {
          jobId: Bun.randomUUIDv7(),
          attempts,
          backoff,
          priority,
          delay,
          removeOnComplete,
          removeOnFail,
          lifo,
        });
        return { id: clone.id! };
      }
      const current = new Job(native, name, {}, {}, id);
      if (operation === "retry")
        await current.retry("failed", { resetAttemptsMade: true, resetAttemptsStarted: true });
      else if (operation === "reschedule") {
        if (!minutes) return 400;
        await current.changeDelay(minutes * 60000);
      } else await current.promote();
      return { id };
    } finally {
      await native.close();
      connection.disconnect();
    }
  } finally {
    raw.close();
  }
}
