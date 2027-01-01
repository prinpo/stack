import { jobsCleanupTimeoutMs } from "./lifecycle";

export class JobsTimeoutError extends Error {
  constructor(
    readonly operation: string,
    readonly context?: { queueName: string; jobId?: string },
  ) {
    super(`Jobs ${operation} timeout`);
    this.name = "JobsTimeoutError";
  }
}

/** One timer bounds the whole close, including any sandbox disposal waits. */
export async function withCleanupDeadline(
  graceMs: number,
  operation: "cleanup" | "loader cleanup",
  close: (drainUntil: number) => Promise<void>,
  onTimeout?: (budget: number) => void,
): Promise<void> {
  const budget = Math.min(2_147_483_647, graceMs + jobsCleanupTimeoutMs);
  const drainUntil = Date.now() + budget - jobsCleanupTimeoutMs;
  const expired = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    onTimeout?.(budget);
    expired.reject(new JobsTimeoutError(operation));
  }, budget);
  try {
    await Promise.race([close(drainUntil), expired.promise]);
  } finally {
    clearTimeout(timer);
  }
}

export async function beforeDeadline<T>(
  promise: Promise<T>,
  deadline: number,
  operation: string,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    void promise.catch(() => {});
    signal.throwIfAborted();
  }
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    void promise.catch(() => {});
    throw new JobsTimeoutError(operation);
  }
  let timer: ReturnType<typeof setTimeout>;
  let aborted: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new JobsTimeoutError(operation)), remaining);
        aborted = () =>
          reject(
            signal?.reason instanceof Error
              ? signal.reason
              : new Error("Job wait aborted", { cause: signal?.reason }),
          );
        signal?.addEventListener("abort", aborted, { once: true });
      }),
    ]);
  } finally {
    clearTimeout(timer!);
    if (aborted) signal?.removeEventListener("abort", aborted);
  }
}
