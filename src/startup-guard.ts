/** A registry can indirectly import an entry module. Reject it before any
 * startup work, including migrations, signal handlers and opening listeners. */
export function assertStartupAllowed() {
  if (process.env._STACK_JOBS_DASHBOARD === "1")
    throw new Error(
      "Cannot start an application from a dashboard registry. Import only definitions.",
    );
}
