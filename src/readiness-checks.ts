import { duration } from "./timeouts";

export type ReadinessCheck = (signal: AbortSignal) => boolean | void | Promise<boolean | void>;
type Check = ReadinessCheck | { check: ReadinessCheck; timeoutMs?: number };
export interface ReadinessOptions {
  critical?: Record<string, Check>;
  optional?: Record<string, Check>;
  timeoutMs?: number;
}

export interface ReadinessReport {
  ok: boolean;
  status: "ready" | "degraded" | "unavailable";
  checks: {
    name: string;
    critical: boolean;
    status: "passed" | "failed" | "timeout";
    durationMs: number;
  }[];
}

type Result = ReadinessReport["checks"][number];

function probe(name: string, critical: boolean, definition: Check, fallback: number) {
  const { check, timeoutMs = fallback } =
    typeof definition === "function" ? { check: definition } : definition;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(name) || typeof check !== "function")
    throw new TypeError("Use a short public check name and a readiness function.");
  duration(timeoutMs, "timeoutMs");

  // Share in-flight work, including a timed-out dependency that ignores abort.
  // Never start another call until the original dependency has settled.
  let pending: Promise<Result> | undefined;
  return () => {
    if (pending) return pending;
    const controller = new AbortController();
    const start = performance.now();
    const result = (status: Result["status"]): Result => ({
      name,
      critical,
      status,
      durationMs: Math.ceil(performance.now() - start),
    });
    pending = new Promise<Result>((resolve) => {
      const expire = () => {
        resolve(result("timeout"));
        controller.abort();
      };
      const finish = (status: Result["status"]) => {
        // A synchronous check or a delayed timer can run past the deadline.
        if (performance.now() - start >= timeoutMs) expire();
        else resolve(result(status));
      };
      const timeout = setTimeout(expire, timeoutMs);
      void Promise.resolve()
        .then(() => check(controller.signal))
        .then(
          (value) => finish(value === undefined || value === true ? "passed" : "failed"),
          () => finish("failed"),
        )
        .finally(() => {
          clearTimeout(timeout);
          pending = undefined;
        });
    });
    return pending;
  };
}

export interface Readiness {
  check(): Promise<ReadinessReport>;
}

const definitions = new WeakSet<Readiness>();

export function isReadiness(value: unknown): value is Readiness {
  return typeof value === "object" && value !== null && definitions.has(value as Readiness);
}

/** Define probes without running them or opening any connections. */
export function defineReadiness(options: ReadinessOptions): Readiness {
  const timeoutMs = duration(options.timeoutMs ?? 2000, "timeoutMs");
  const critical = Object.entries(options.critical ?? {});
  const optional = Object.entries(options.optional ?? {});
  const names = [...critical, ...optional].map(([name]) => name);
  if (!names.length || names.length > 64 || new Set(names).size !== names.length)
    throw new TypeError("Define between 1 and 64 uniquely named readiness checks.");
  const probes = [
    ...critical.map(([name, check]) => probe(name, true, check, timeoutMs)),
    ...optional.map(([name, check]) => probe(name, false, check, timeoutMs)),
  ];
  const readiness = Object.freeze({
    async check(): Promise<ReadinessReport> {
      const checks = await Promise.all(probes.map((run) => run()));
      const failures = checks.filter((check) => check.status !== "passed");
      const ok = !failures.some((check) => check.critical);
      return { ok, status: !ok ? "unavailable" : failures.length ? "degraded" : "ready", checks };
    },
  });
  definitions.add(readiness);
  return readiness;
}
