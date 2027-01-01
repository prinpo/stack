import type { DashboardStore } from "./shared/store";

type Environment = Record<string, string | undefined>;
export function queues(value = ""): DashboardStore["registry"] {
  const names = new Set<string>();
  const entries = value.split(",");
  if (entries.length > 100) throw new Error("WORKERS_QUEUES accepts at most 100 queues.");
  return entries.map((entry) => {
    const [name, telemetry = "mixed", extra] = entry.trim().split(":");
    if (
      !name ||
      name !== name.trim() ||
      /[\p{Cc}]/u.test(name) ||
      Buffer.byteLength(name) > 512 ||
      names.has(name) ||
      extra !== undefined ||
      (telemetry !== "stack" && telemetry !== "native" && telemetry !== "mixed")
    )
      throw new Error(
        "Set WORKERS_QUEUES to unique queue names with optional :native, :mixed or :stack.",
      );
    names.add(name);
    return { name, alias: name, telemetry };
  });
}

async function redis(env: Environment) {
  const { WORKERS_REDIS_URL: direct, WORKERS_REDIS_URL_FILE: file } = env;
  if ((direct === undefined) === (file === undefined))
    throw new Error("Set exactly one of WORKERS_REDIS_URL and WORKERS_REDIS_URL_FILE.");
  let url: URL;
  try {
    const value = direct ?? (await Bun.file(file!).text()).trimEnd();
    if (!/^rediss?:\/\/[^\s?#]+$/.test(value)) throw new Error();
    url = new URL(value);
    if (
      !url.hostname ||
      url.port === "0" ||
      !/^\/?\d*$/.test(url.pathname) ||
      !Number.isSafeInteger(Number(url.pathname.slice(1)))
    )
      throw new Error();
  } catch {
    throw new Error("Invalid Redis URL or unreadable secret. Use redis[s]://host:port/db.");
  }
  const remote = !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  const secure = url.protocol === "rediss:";
  if (remote && !secure && env.WORKERS_ALLOW_PLAINTEXT_REDIS !== "true")
    throw new Error("Use rediss:// or explicitly permit plaintext Redis on a trusted network.");
  const database = Number(url.pathname.slice(1));
  return {
    remote,
    target: {
      url: url.href,
      database,
      transport: secure ? "TLS" : remote ? "Plain TCP" : "Loopback",
      redisUri: url.protocol + "//" + url.host + "/" + database,
    },
  };
}

export function listener(env: Environment) {
  const hostname = env.WORKERS_HOST ?? "127.0.0.1";
  const port = env.WORKERS_PORT ?? "7085";
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)
    throw new Error("Invalid WORKERS_PORT.");
  if (hostname !== "127.0.0.1" && hostname !== "0.0.0.0") throw new Error("Invalid WORKERS_HOST.");
  if (hostname === "0.0.0.0" && !env.WORKERS_ORIGIN)
    throw new Error("Private deployment requires WORKERS_ORIGIN and a protected network.");
  const input = env.WORKERS_ORIGIN ?? "http://127.0.0.1:" + Number(port);
  const origin = URL.parse(input);
  if (
    !origin ||
    !["http:", "https:"].includes(origin.protocol) ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash ||
    (origin.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname))
  )
    throw new Error("WORKERS_ORIGIN must be an HTTPS origin or loopback HTTP origin.");
  return { hostname, port: Number(port), origin };
}

export async function configuration(env: Environment) {
  const bind = listener(env);
  const registry = queues(env.WORKERS_QUEUES);
  const prefix = env.WORKERS_PREFIX ?? "bull";
  if (
    !prefix ||
    prefix.trim() !== prefix ||
    /[\p{Cc}]/u.test(prefix) ||
    Buffer.byteLength(prefix) > 512
  )
    throw new Error("Invalid WORKERS_PREFIX.");
  const { remote, target } = await redis(env);
  return { ...bind, remote, store: { registry, prefix, target } };
}
