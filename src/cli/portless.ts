/** PORT on its own remains Stack's ordinary backend override. */
export function portlessOrigin(env: NodeJS.ProcessEnv) {
  if (!env.PORTLESS_URL || !env.PORT) return;
  const port = Number(env.PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Portless requires a valid PORT between 1 and 65535.");
  return {
    url: new URL(env.PORTLESS_URL).origin,
    host: env.HOST || "127.0.0.1",
    port: String(port),
  };
}

/** Keep other Stack sessions from picking this port during startup and watcher restarts. */
export function reserveApiPort(publicPort: string) {
  const socket = { data() {} };
  for (let attempt = 0; attempt < 20; attempt++) {
    using probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket });
    const port = String(probe.port);
    if (port === publicPort) continue;
    try {
      // As with Compose, an abstract socket releases its lock even on SIGKILL.
      const lock = Bun.listen({ unix: `\0prinpo-stack-api-${port}`, socket });
      return { port, [Symbol.dispose]: () => lock.stop(true) };
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EADDRINUSE")) throw error;
    }
  }
  throw new Error("Could not allocate a private development API port.");
}
