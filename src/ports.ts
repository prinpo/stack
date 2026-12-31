import { readServerConnection } from "./env/server";

const socket = { data() {} };

/** Only an occupied address warrants a retry. Zero requests an OS-assigned port. */
export function onAvailablePort<T>(requested: number, bind: (port: number) => T) {
  for (let port = requested; ; port++) {
    try {
      const result = bind(port);
      if (port !== requested)
        console.log(`Port ${requested} is in use. Using port ${port} instead.`);
      return result;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EADDRINUSE")) throw error;
      if (port === 0 || port >= 65535) throw error;
    }
  }
}

const localPorts = new Set<number>();

// On Linux an abstract socket coordinates Stack processes across the gap between
// probing TCP and starting HTTP, including watcher restarts. It dies with its owner.
function lockPort(port: number) {
  if (!port) return;
  if (process.platform === "linux")
    return Bun.listen({ unix: `\0prinpo-stack-api-${port}`, socket });
  // Other platforms still coordinate the API and Vite within a session.
  if (localPorts.has(port))
    throw Object.assign(new Error(`Port ${port} is already reserved.`), { code: "EADDRINUSE" });
  localPorts.add(port);
  return { [Symbol.dispose]: () => localPorts.delete(port) };
}

/** Pick the port before loading modules that capture PORT or configuring a proxy. */
export function reservePort(hostname: string, requested: number, strict = false) {
  const reserve = (port: number) => {
    // Never probe another session's port while it is about to start HTTP.
    using locks = new DisposableStack();
    if (port) locks.use(lockPort(port));
    using probe = Bun.listen({ hostname, port, reusePort: false, socket });
    if (!port) locks.use(lockPort(probe.port));
    const reservation = locks.move();
    return { port: probe.port, [Symbol.dispose]: () => reservation.dispose() };
  };
  return strict ? reserve(requested) : onAvailablePort(requested, reserve);
}

/** Resolve connection providers once and pin the same address for every consumer. */
export async function reserveServerPort(options: {
  server?: string;
  localSession?: NodeJS.ProcessEnv;
}) {
  const connection = await readServerConnection({
    server: options.server,
    values: options.localSession,
  });
  // Preview runs production builds, but its local supervisor owns the listener.
  const strict = connection.mode === "production" && !options.localSession;
  const reservation = reservePort(connection.host, connection.port, strict);
  return {
    ...connection,
    ...reservation,
    env: { HOST: connection.host, PORT: String(reservation.port) },
  };
}

/** Managed sessions already selected one port for the API, worker and proxy. */
export async function prepareServerPort(server?: string) {
  if (process.env._STACK_LOCAL_SESSION === "1" && process.env.PORT) return;
  const reservation = await reserveServerPort({ server });
  Object.assign(process.env, reservation.env);
  return reservation;
}

/** Start a local tool independently of the application's HOST and PORT. */
export function listenLoopback({
  port,
  fetch,
  maxRequestBodySize,
}: {
  port: number;
  fetch: (request: Request, server: Bun.Server<undefined>) => Response | Promise<Response>;
  maxRequestBodySize?: number;
}) {
  return onAvailablePort(port, (candidate) => {
    using _lock = lockPort(candidate);
    return Bun.serve({
      hostname: "127.0.0.1",
      port: candidate,
      reusePort: false,
      development: false,
      maxRequestBodySize,
      fetch,
    });
  });
}
