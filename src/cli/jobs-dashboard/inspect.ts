import { RedisClient } from "bun";

import type { Registry, redisTarget } from "./registry";

import {
  type State,
  bucketCount,
  counts,
  privateFields,
  records,
  states,
  summaryFields,
} from "./queries";

type Target = ReturnType<typeof redisTarget>;
type Worker = {
  id: string;
  name: string;
  age: number;
  idle: number;
  identity?: {
    id: string;
    started: number;
    host: string;
    pid: number;
    service: string;
    concurrency: number;
  };
};

function identity(name: string) {
  const match =
    /:stack:([a-f0-9-]{36}):(\d{13}):([\w.-]{0,100}):(\d{1,10}):([\w.-]{0,100}):(\d{1,10})$/.exec(
      name,
    );
  if (!match) return { name: name.slice(0, 128) };
  const [, id, started, host, pid, service, concurrency] = match;
  return {
    name: name.slice(0, match.index).slice(0, 128),
    identity: {
      id,
      started: Number(started),
      host,
      pid: Number(pid),
      service,
      concurrency: Number(concurrency),
    },
  };
}
const rangeMinutes = { "15m": 15, "1h": 60, "24h": 1440 };
export type Selection = {
  queue: number;
  state?: State;
  page: number;
  id?: string;
  range?: keyof typeof rangeMinutes;
  start?: number;
  holds?: boolean;
};

export function selection(params: URLSearchParams, queues: Registry): Selection | undefined {
  const queue = Number(params.get("queue"));
  const state = params.get("state") as State | null;
  const page = Number(params.get("page"));
  const id = params.get("id");
  const start = params.has("start") ? Number(params.get("start")) : undefined;
  const holds = params.has("holds");
  const range = params.get("range") ?? "1h";
  if (
    (holds && state !== "delayed") ||
    (start !== undefined &&
      ((state !== "completed" && state !== "failed") ||
        !Number.isSafeInteger(start) ||
        start <= 0 ||
        start > Date.now())) ||
    (range !== "15m" && range !== "1h" && range !== "24h") ||
    !Number.isInteger(queue) ||
    !queues[queue] ||
    (state !== null && !states.includes(state)) ||
    !Number.isInteger(page) ||
    page < 0 ||
    page >= 400 ||
    (!state && page) ||
    (id !== null &&
      (!id || Buffer.byteLength(id) > 512 || (id.includes(":") && id.split(":").length !== 3)))
  )
    return;
  return { queue, page, holds, state: state ?? undefined, id: id ?? undefined, range, start };
}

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

async function workerConnections(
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
          ...identity(name.slice(names[index].length + 3)),
          age: Number(age),
          idle: Number(idle),
        });
    }
    return workers;
  } catch {
    return null;
  }
}

async function readSnapshot(
  client: RedisClient,
  target: Target,
  registry: Registry,
  prefix: string,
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
  const range = query.range ?? "1h";
  const time = Date.now();
  const width = (rangeMinutes[range] * 60_000) / bucketCount;
  const [
    workers,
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
    workerConnections(client, registry, prefix, target.database),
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
      String(query.page * 25),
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
      workers: workers?.[index] ?? null,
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
  return { queues, jobs, job, time, activity, interval, heldCount };
}

export async function inspect(
  target: Target,
  registry: Registry,
  prefix: string,
  payloads: boolean,
  query: Selection,
) {
  const client = new RedisClient(target.url, {
    tls: target.tls,
    autoReconnect: false,
    maxRetries: 0,
    connectionTimeout: 2500,
  });
  let timer: Timer | undefined;
  try {
    return await Promise.race([
      client.connect().then(() => readSnapshot(client, target, registry, prefix, payloads, query)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Redis timeout")), 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    client.close();
  }
}

export type Snapshot = Awaited<ReturnType<typeof inspect>> & {
  profile: string;
  redisUri: string;
  actions: boolean;
  remote: boolean;
  transport: string;
  database: number;
  payloads: boolean;
};
