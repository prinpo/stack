import type { ChildProcess } from "node:child_process";

import { createConnection } from "node:net";
import { networkInterfaces } from "node:os";
import { relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { Area } from "./output";
import type { capabilities } from "./project";

import { frontendListener } from "./frontend";
import { type portlessOrigin, sessionListeners } from "./listeners";
import { environment } from "./options";

function localHost(host: string) {
  return ["0.0.0.0", "::"].includes(host) ? "127.0.0.1" : host.replace(/^\[|\]$/g, "");
}

function httpOrigin(host: string, port: string) {
  const name = localHost(host);
  return new URL(`http://${name.includes(":") ? "[" + name + "]" : name}:${port}`).origin;
}

// A configured Vite origin may name a remote reverse proxy. Only probe local listeners.
function frontendHost(origin: string) {
  const host = localHost(new URL(origin).hostname);
  if (
    host === "localhost" ||
    Object.values(networkInterfaces())
      .flat()
      .some((ip) => ip?.address === host)
  )
    return host;
  return "localhost";
}

function listening(host: string, port: number) {
  return new Promise<boolean>((done) => {
    const socket = createConnection({ host, port });
    const finish = (ready: boolean) => {
      socket.destroy();
      done(ready);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.setTimeout(500, () => finish(false));
  });
}

/** Per-app state lives in its own cwd alongside the ordinary dev session. */
export class WorkspaceSession {
  private needed = new Set<Area>();
  private ready = new Set<ChildProcess>();
  private active = new Map<Area, ChildProcess>();
  private stoppingSession = false;
  private addresses = new Map<Area, { host: string; port: number }>();
  private origins: { frontend?: string; backend?: string; origin: string | null } = {
    origin: null,
  };

  constructor(private emit: (event: string, details?: object) => void) {}

  async listeners(
    ports: DisposableStack,
    app: ReturnType<typeof capabilities>,
    env: NodeJS.ProcessEnv,
    portless: ReturnType<typeof portlessOrigin>,
  ) {
    // Pin frontend-only apps too, so readiness refers to the same port Vite will bind.
    const listeners = await sessionListeners(
      ports,
      portless ? app : { ...app, frontend: false },
      env,
      true,
      portless,
    );
    const { overrides, frontendArgs } = listeners;
    let frontend, backend;
    if (app.frontend) {
      this.needed.add("frontend");
      if (portless) {
        frontend = portless.url;
        this.addresses.set("frontend", {
          host: localHost(portless.host),
          port: Number(portless.port),
        });
      } else {
        const vite = await frontendListener(env, ports);
        frontend = new URL(vite.origin).origin;
        frontendArgs.push(...vite.args);
        if (!env.APP_ORIGIN) overrides._STACK_FRONTEND_ORIGIN = vite.origin;
        this.addresses.set("frontend", {
          host: frontendHost(frontend),
          port: Number(vite.args[vite.args.indexOf("--port") + 1]),
        });
      }
    }
    if (app.backend) {
      this.needed.add("backend");
      const host = localHost(overrides.HOST ?? portless!.host);
      const port = overrides.PORT ?? portless!.port;
      backend = httpOrigin(host, port);
      this.addresses.set("backend", { host, port: Number(port) });
    }
    if (app.worker) this.needed.add("worker");
    this.origins = { origin: portless?.url ?? frontend ?? backend ?? null, frontend, backend };
    return listeners;
  }

  observe(area: Area, child: ChildProcess) {
    this.active.set(area, child);
    this.emit("started", { area, pid: child.pid });
    child.once("exit", (code, signal) => {
      if (this.active.get(area) === child) this.active.delete(area);
      this.ready.delete(child);
      this.emit("exited", { area, pid: child.pid, code, signal });
    });
    const ready = () => {
      if (this.stoppingSession || this.active.get(area) !== child || this.ready.has(child)) return;
      this.ready.add(child);
      if (this.ready.size === this.needed.size) this.emit("ready", this.origins);
    };
    const address = this.addresses.get(area);
    if (address) {
      const { host, port } = address;
      const wait = async () => {
        while (!this.stoppingSession && this.active.get(area) === child) {
          if (await listening(host, port)) return ready();
          await sleep(75);
        }
      };
      void wait();
    } else if (area === "worker") {
      child.on("message", (message) => {
        if (message === "stack:worker-ready") ready();
      });
    }
  }

  restarting(path: string, previous: ChildProcess[]) {
    this.emit("restarting", { changed: relative(process.cwd(), path) });
    for (const [area, child] of this.active) {
      if (!previous.includes(child)) continue;
      this.active.delete(area);
      this.ready.delete(child);
    }
  }

  stopping() {
    if (!this.stoppingSession) this.emit("stopping");
    this.stoppingSession = true;
  }
}

if (import.meta.main) {
  const prefix = process.env._STACK_WORKSPACE_EVENT!;
  delete process.env._STACK_WORKSPACE_EVENT;
  const session = new WorkspaceSession((event, details) => {
    // Portless forwards stdio but doesn't forward an IPC descriptor. Frame each message
    // separately, even after a hook that wrote an incomplete line.
    process.stdout.write("\n" + prefix + JSON.stringify({ event, ...details }) + "\n");
  });
  const { developmentSession } = await import("./lifecycle");
  try {
    await developmentSession(environment(process.argv[2], "development"), session);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode ||= 1;
  }
}
