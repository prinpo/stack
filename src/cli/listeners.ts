import type { capabilities } from "./project";

import { reservePort, reserveServerPort } from "../ports";
import { frontendListener } from "./frontend";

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
function reserveApiPort(publicPort: string) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const api = reservePort("127.0.0.1", 0);
    if (String(api.port) !== publicPort) return api;
    api[Symbol.dispose]();
  }
  throw new Error("Could not allocate a private development API port.");
}

/** Resolve owned listeners together, before the worker, API and proxy load their environments. */
export async function sessionListeners(
  ports: DisposableStack,
  app: ReturnType<typeof capabilities>,
  env: NodeJS.ProcessEnv,
  watching: boolean,
  origin: ReturnType<typeof portlessOrigin>,
) {
  const overrides: NodeJS.ProcessEnv = {};
  const frontendArgs: string[] = [];
  if (origin && app.frontend) {
    // Portless owns the public listener. Keep it out of the managed proxy target.
    frontendArgs.push("--strictPort", "--host", origin.host, "--port", origin.port);
    overrides.HOST = app.backend ? "127.0.0.1" : undefined;
    overrides.PORT = app.backend ? String(ports.use(reserveApiPort(origin.port)).port) : undefined;
  } else if (!origin) {
    if (app.backend || (!watching && app.frontend))
      Object.assign(overrides, ports.use(await reserveServerPort({ localSession: env })).env);
    if (watching && app.frontend && (app.backend || app.worker)) {
      const vite = await frontendListener(env, ports);
      frontendArgs.push(...vite.args);
      if (!env.APP_ORIGIN) overrides._STACK_FRONTEND_ORIGIN = vite.origin;
    }
  }
  return { overrides, frontendArgs };
}
