import type { RedisClient } from "bun";

import { beat, count, keys, lifetime } from "./worker-protocol";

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
