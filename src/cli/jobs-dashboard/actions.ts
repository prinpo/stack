import { Job, Queue, createBunRedisClient } from "bullmq";
import { RedisClient } from "bun";
import { z } from "zod";

import type { QueueDefinitions } from "../../jobs/types";
import type { Registry, redisTarget } from "./registry";

import { validateInput } from "../../jobs/validation";
import { inspect, selection } from "./inspect";
import { available, operations } from "./operations";
import { holdScore, holdUntil } from "./queries";

const schema = z.strictObject({
  queue: z.int().nonnegative(),
  id: z.string().min(1).max(512),
  name: z.string(),
  created: z.int(),
  state: z.string(),
  held: z.boolean(),
  operation: z.enum(operations),
  input: z.string().optional(),
  version: z.string().optional(),
  minutes: z.int().min(1).max(525600).optional(),
});

// BullMQ has no conditional updateData or per-job pause. Verify membership
// and identity in the same Redis script as the change. Never touch active jobs.
const update = `
local key, source, delayed, events = unpack(KEYS)
local id, name, created, state, operation, version, input, now = unpack(ARGV)
if redis.call("HGET", key, "name") ~= name or redis.call("HGET", key, "timestamp") ~= created then return 0 end
local list = state == "wait" or state == "paused"
if list then
  if not redis.call("LPOS", source, id, "MAXLEN", 10000) then return 0 end
elseif not redis.call("ZSCORE", source, id) then return 0 end
if operation == "edit" then
  if redis.call("HSTRLEN", key, "data") > 65536 or redis.sha1hex(redis.call("HGET", key, "data") or "") ~= version then return 0 end
  redis.call("HSET", key, "data", input)
  return 1
end
if operation ~= "pause" or tonumber(redis.call("ZSCORE", delayed, id)) == ${holdScore} then return 0 end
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

export async function changeJob(
  target: ReturnType<typeof redisTarget>,
  registry: Registry,
  queues: QueueDefinitions,
  prefix: string,
  payloads: boolean,
  body: unknown,
) {
  const parsed = schema.safeParse(body);
  if (!parsed.success) return 400;
  const { queue, id, name, created, state, held, operation, input, version, minutes } = parsed.data;
  const query = selection(new URLSearchParams({ queue: String(queue), id }), registry);
  if (!query) return 400;
  const definition = queues[registry[queue].alias];
  if (!Object.hasOwn(definition.jobs, name)) return 403;
  const writingInput = operation === "edit" || operation === "clone";
  if (writingInput && !payloads) return 403;
  const { job } = await inspect(target, registry, prefix, writingInput, query);
  if (
    !job ||
    job.name !== name ||
    job.created !== created ||
    job.state !== state ||
    job.held !== held ||
    !available(job, payloads).includes(operation)
  )
    return 409;
  let data: unknown;
  if (writingInput) {
    if (version !== job.payload?.inputVersion) return 409;
    if (input === undefined) return 400;
    try {
      data = JSON.parse(input);
      if (Buffer.byteLength(JSON.stringify(data)) > 65536) return 413;
      await validateInput(definition.jobs[name], data, name);
    } catch {
      return 422;
    }
  }
  const raw = new RedisClient(target.url, {
    tls: target.tls,
    autoReconnect: false,
    maxRetries: 0,
    connectionTimeout: 2500,
  });
  try {
    if (operation === "edit" || operation === "pause") {
      const base = prefix + ":" + definition.name + ":";
      const changed = await raw.send("EVAL", [
        update,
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
        const { attempts, backoff, priority, delay, removeOnComplete, removeOnFail, lifo } = {
          ...definition.options?.defaultJobOptions,
          ...definition.jobs[name].defaults,
        };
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
