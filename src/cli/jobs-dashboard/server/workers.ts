import type { RedisClient } from "bun";

import type { Registry } from "./registry";

import { parseWorkerNameSuffix } from "../../../jobs/worker-identity";

type Worker = ReturnType<typeof parseWorkerNameSuffix> & { id: string; age: number; idle: number };

export async function workerConnections(
  client: RedisClient,
  queues: Registry,
  prefix: string,
  database: number,
) {
  try {
    // CLIENT LIST has no pagination. Avoid requesting it on large installations.
    const info = await client.send("INFO", ["clients"]);
    const connected = Number(/connected_clients:(\d+)/.exec(info)?.[1]);
    if (!(connected <= 1000)) return null;
    const clients: string = await client.send("CLIENT", ["LIST", "TYPE", "normal"]);
    const workers = queues.map((): Worker[] => []);
    const names = queues.map((queue) => `${prefix}:${Buffer.from(queue.name).toString("base64")}`);
    for (const line of clients.split("\n")) {
      const { id, name, age, idle, db } = Object.fromEntries(
        line.split(" ").map((pair) => {
          const split = pair.indexOf("=");
          return [pair.slice(0, split), pair.slice(split + 1)];
        }),
      );
      if (!name || Number(db) !== database) continue;
      const index = names.findIndex((base) => name === base || name.startsWith(base + ":w:"));
      if (index >= 0)
        workers[index].push({
          id,
          ...parseWorkerNameSuffix(name.slice(names[index].length)),
          age: Number(age),
          idle: Number(idle),
        });
    }
    return workers;
  } catch {
    return null;
  }
}
