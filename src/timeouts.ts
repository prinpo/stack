export function duration(value: number, name: string, allowZero = false) {
  if (!Number.isSafeInteger(value) || value < (allowZero ? 0 : 1) || value > 2_147_483_647)
    throw new TypeError(
      `${name} must be ${allowZero ? "a nonnegative" : "a positive"} integer no greater than 2147483647`,
    );
  return value;
}

export function exitOnShutdownTimeout(host: string, budget: number, phase: string, status: number) {
  console.error(`${host} shutdown timed out after ${budget} ms (${phase})`);
  process.exit(status);
}

/** Keep cleanup alive until it settles. Unref afterwards to bound leftover handles. */
export function shutdownDeadline(
  host: string,
  timeoutMs: number,
  shutdown: { status: number; phase: string },
) {
  const budget = Math.min(2_147_483_647, timeoutMs);
  process.exitCode = shutdown.status;
  return setTimeout(() => {
    exitOnShutdownTimeout(
      host,
      budget,
      shutdown.phase,
      process.exitCode === 1 ? 1 : shutdown.status,
    );
  }, budget);
}
