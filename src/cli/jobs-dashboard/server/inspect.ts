import type { RedisClient } from "bun";

import type { DashboardStore } from "./store";
import type { Selection } from "./validation";

import { readWorkerLeases } from "../../../jobs/worker-identity";
import { pageSize, rangeMinutes } from "../pagination";
import {
  type State,
  bucketCount,
  counts,
  privateFields,
  records,
  schedules,
  states,
  summaryFields,
} from "./queries";
import { readRedis } from "./store";

function durationSummary(durations: number[]) {
  durations.sort((a, b) => a - b);
  const sampleSize = durations.length;
  const middle = Math.floor(sampleSize / 2);
  return {
    sampleSize,
    median: !sampleSize
      ? null
      : sampleSize % 2
        ? durations[middle]
        : (durations[middle - 1] + durations[middle]) / 2,
    p95: durations[Math.ceil(sampleSize * 0.95) - 1] ?? null,
  };
}

function decode(value: string | null): unknown {
  if (value === null) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function progress(raw: string | null) {
  const value = decode(raw);
  if (value === undefined || value === 0) return { phase: "processing", percent: 0 };
  if (
    typeof value !== "object" ||
    !value ||
    !("percent" in value) ||
    typeof value.percent !== "number" ||
    value.percent < 0 ||
    value.percent > 100
  )
    return null;
  return {
    phase: "phase" in value && typeof value.phase === "string" ? value.phase : "processing",
    percent: value.percent,
  };
}

function summary(id: string, state: State | "unknown", row: (string | null)[]) {
  const options = decode(row[8]);
  const attempts =
    options && typeof options === "object" && "attempts" in options ? options.attempts : undefined;
  return {
    id,
    state,
    name: row[0]!,
    created: Number(row[1]),
    started: Number(row[2]),
    finished: Number(row[3]),
    attemptsStarted: Number(row[4]),
    attemptsMade: Number(row[5]),
    stalls: Number(row[6]),
    progress: progress(row[7]),
    attempts: typeof attempts === "number" ? attempts || 1 : null,
    priority: Number(row[9]),
    delay: Number(row[10]),
    worker: row[11],
    held: state === "delayed" && row.at(-1) === "held",
  };
}

async function readSnapshot(
  client: RedisClient,
  { registry, prefix }: DashboardStore,
  payloads: boolean,
  query: Selection,
) {
  function read<T>(script: string, keys: string[], args: string[] = []): Promise<T> {
    return client.send("EVAL_RO", [script, String(keys.length), ...keys, ...args]);
  }
  const queueKey = (name: string) => `${prefix}:${name}:`;
  const keys = (name: string) => [
    ...states.map((state) => queueKey(name) + state),
    queueKey(name) + "meta",
  ];
  type Fields = (string | null)[];
  type Result = [
    totals: number[],
    page: [string, number, Fields][],
    position: number,
    detail: Fields,
    events: [string, string, string | null][],
    logCount: number,
    logs: string[],
    buckets: [number, number][],
    durations: number[],
    intervalTotal: number | null,
    heldCount: number,
  ];
  const selected = registry[query.queue];
  const range = query.range;
  const time = Date.now();
  const width = (rangeMinutes[range] * 60_000) / bucketCount;
  const [
    workers,
    scheduleData,
    otherCounts,
    [
      selectedCounts,
      page,
      position,
      row,
      events,
      logCount,
      logs,
      countsByTime,
      durations,
      intervalTotal,
      heldCount,
    ],
  ] = await Promise.all([
    Promise.all(
      registry.map(({ name }, index) =>
        readWorkerLeases(client, queueKey(name), index === query.queue),
      ),
    ),
    read<[number, Fields[]]>(schedules, [queueKey(selected.name) + "repeat"]).catch(() => null),
    Promise.all(
      registry.map((queue, index) =>
        index === query.queue
          ? Promise.resolve(null)
          : read<number[]>(counts, keys(queue.name), [queueKey(queue.name)]),
      ),
    ),
    read<Result>(records, keys(selected.name), [
      queueKey(selected.name),
      String(query.state ? states.indexOf(query.state) + 1 : 0),
      String(query.page * pageSize),
      query.id ?? "",
      String(time),
      String(width),
      query.holds ? "holds" : query.start === undefined ? "" : String(query.start),
      ...summaryFields,
      ...(payloads ? privateFields : []),
    ]),
  ]);
  const queues = registry.map((queue, index) => {
    const values = otherCounts[index] ?? selectedCounts;
    const totals = Object.fromEntries(states.map((state, i) => [state, values[i]])) as Record<
      State,
      number
    >;
    return {
      ...queue,
      totals,
      paused: !!values[states.length],
      oldestWaiting: values[states.length + 1] ?? null,
      workerCount: workers[index]?.count ?? null,
      workers: index === query.queue ? (workers[index]?.workers ?? null) : null,
    };
  });
  const jobs = page.map(([id, index, fields]) => summary(id, states[index - 1], fields));
  function detail(id: string) {
    const job = summary(id, states[position - 1] ?? "unknown", row);
    return {
      ...job,
      events: events.map(([key, event, data]) => ({
        time: Number(key.split("-")[0]),
        event,
        progress: data ? progress(data) : null,
      })),
      payload: payloads
        ? {
            input: decode(row[12]),
            inputVersion:
              row[12] && row[12] !== "[omitted: size limit]" ? Bun.SHA1.hash(row[12], "hex") : null,
            output: decode(row[13]),
            error: row[14],
            traces: decode(row[15]),
            deferredFailure: row[16],
            parent: row[17],
            deduplication: row[18],
            repeat: row[19],
            options: decode(row[8]),
            logCount,
            logs,
          }
        : undefined,
    };
  }
  const job = query.id && row.length ? detail(query.id) : null;
  if (!query.state) {
    const latest = (item: (typeof jobs)[number]) => item.finished || item.started || item.created;
    jobs.sort((a, b) => latest(b) - latest(a));
  }
  const activity = {
    range,
    buckets: countsByTime.map(([completed, failed], index) => {
      const start = time + 1 - (bucketCount - index) * width;
      return { start, end: start + width, completed, failed };
    }),
    duration: durationSummary(durations),
  };
  const interval =
    query.start === undefined
      ? null
      : { start: query.start, end: query.start + width, total: intervalTotal ?? 0 };
  const schedulers = scheduleData && {
    total: scheduleData[0],
    items: scheduleData[1].map(([id, next, name, every, pattern, timezone, iteration, limit]) => ({
      id: id!,
      nextAt: Number(next),
      name,
      every: Number(every) || null,
      pattern,
      timezone,
      iteration: Number(iteration) || null,
      limit: Number(limit) || null,
    })),
  };
  return { queues, jobs, job, time, activity, interval, heldCount, schedulers };
}

export async function inspect(store: DashboardStore, payloads: boolean, query: Selection) {
  return readRedis(store, (client) => readSnapshot(client, store, payloads, query));
}
