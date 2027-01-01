import { z } from "zod";

// One sorted set and one hash per queue. Redis 7.2 has no hash field expiry.
// Use the Redis clock both ways so a skewed observer cannot revive a worker.
export const interval = 5000;
export const lifetime = 3 * interval;
export const keys = (base: string) => [base + "stack:workers", base + "stack:beats"];
export const clock = `
local t = redis.call("TIME")
local now = t[1] * 1000 + math.floor(t[2] / 1000)
`;
export const count = `${clock}
local min = "(" .. now
local total = redis.call("ZCOUNT", KEYS[1], min, "+inf")
`;
const label = z.string().max(100);
const natural = z.int().nonnegative();
export const beat = z.object({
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
