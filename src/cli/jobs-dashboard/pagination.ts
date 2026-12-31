import type { Selection, Snapshot } from "./client";

export const pageSize = 25;
export const maxPages = 400;
export const sampleSize = 8;
export const rangeMinutes = { "15m": 15, "1h": 60, "24h": 1440 };
export const ranges = Object.keys(rangeMinutes) as (keyof typeof rangeMinutes)[];

export function retained(data: Snapshot, query: Selection) {
  if (query.holds) return data.heldCount;
  return data.interval?.total ?? (query.state ? data.queues[query.queue].totals[query.state] : 0);
}
