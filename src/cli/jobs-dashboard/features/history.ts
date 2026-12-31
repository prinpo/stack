import type { Snapshot } from "../client";
import type { Queue } from "./common";

export const historySize = 30;

export type Sample = Pick<Snapshot, "time"> & {
  totals: Queue["totals"][];
  connections: (Map<string, NonNullable<Queue["workers"]>[number]> | null)[];
};

export function recordSample(previous: Sample[], data: Snapshot) {
  const sample = {
    time: data.time,
    totals: data.queues.map((q) => q.totals),
    connections: data.queues.map((q) =>
      q.workers ? new Map(q.workers.map((w) => [w.identity?.id ?? w.id, w])) : null,
    ),
  };
  // Coalesce rapid navigation only when the worker identities are unchanged.
  // Otherwise the last sighting could disappear on an immediate refresh.
  const last = previous.at(-1);
  const replace =
    last &&
    sample.time - last.time < 2000 &&
    sample.connections.every((current, i) => {
      const prior = last.connections[i];
      if (!current || !prior) return current === prior;
      return current.size === prior.size && [...current.keys()].every((id) => prior.has(id));
    });
  return [...(replace ? previous.slice(0, -1) : previous.slice(1 - historySize)), sample];
}
