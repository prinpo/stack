import type { Snapshot } from "../client";
import type { Queue } from "./common";

export const historySize = 30;

type Heartbeats = {
  workers: Map<string, NonNullable<Queue["workers"]>[number]>;
  complete: boolean;
};

export type Sample = Pick<Snapshot, "time"> & {
  totals: Queue["totals"][];
  heartbeats: (Heartbeats | null)[];
};

// A partial sample can establish presence only. Other queues have counts alone.
export function observed(sample: Sample, index: number, id: string) {
  const view = sample.heartbeats[index];
  if (view?.workers.has(id)) return true;
  return view?.complete ? false : undefined;
}

export function recordSample(previous: Sample[], data: Snapshot) {
  const sample: Sample = {
    time: data.time,
    totals: data.queues.map((q) => q.totals),
    heartbeats: data.queues.map((q) => {
      if (!q.workers) return null;
      const workers = new Map(q.workers.map((w) => [w.identity.id, w]));
      return { workers, complete: workers.size === q.workerCount };
    }),
  };
  // Coalesce rapid navigation only when the worker identities and coverage are unchanged.
  const last = previous.at(-1);
  const replace =
    last &&
    sample.time - last.time < 2000 &&
    sample.heartbeats.every((current, i) => {
      const prior = last.heartbeats[i];
      if (!current || !prior) return current === prior;
      return (
        current.complete === prior.complete &&
        current.workers.size === prior.workers.size &&
        [...current.workers.keys()].every((id) => prior.workers.has(id))
      );
    });
  return [...(replace ? previous.slice(0, -1) : previous.slice(1 - historySize)), sample];
}
