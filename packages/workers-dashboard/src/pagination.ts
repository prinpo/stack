import type { Selection, Snapshot } from "./client";

export * from "./shared/limits";
export function retained(data: Snapshot, query: Selection) {
  if (query.holds) return data.heldCount ?? 0;
  return data.interval?.total ?? (query.state ? data.queues[query.queue].totals[query.state] : 0);
}
