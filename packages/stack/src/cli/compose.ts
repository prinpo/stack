import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { type Server, createServer } from "node:net";

import type { ComposePolicy } from "../config/schema";

import { composeFiles, inspectCompose } from "./project";
import { stop } from "./tools";

async function runDocker(
  env: NodeJS.ProcessEnv,
  args: string[],
  options: { signal?: AbortSignal; timeout?: number; capture?: boolean } = {},
) {
  const { signal, timeout, capture } = options;
  if (signal?.aborted) return { status: Number(signal.reason), stdout: "" };
  const child = spawn("docker", args, {
    env,
    detached: true,
    stdio: ["ignore", capture ? "pipe" : "inherit", "inherit"],
  });
  let stdout = "";
  child.stdout?.on("data", (chunk) => {
    stdout += chunk;
  });
  let stopping: Promise<void> | undefined;
  let timedOut = false;
  const cancel = () => {
    stopping ??= stop(child);
  };
  signal?.addEventListener("abort", cancel, { once: true });
  const timer = timeout
    ? setTimeout(() => {
        timedOut = true;
        console.error(`Docker command timed out: docker ${args.join(" ")}`);
        cancel();
      }, timeout)
    : undefined;
  try {
    const status = await new Promise<number>((done) => {
      child.once("error", (error) => {
        console.error(error.message);
        done(1);
      });
      child.once("close", (code) => done(code ?? 1));
    });
    await stopping;
    return { status: signal?.aborted ? Number(signal.reason) : timedOut ? 1 : status, stdout };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

type ComposeMode = keyof typeof composeFiles;

function composeProject(mode: ComposeMode, command: string, env: NodeJS.ProcessEnv = process.env) {
  const docker = runDocker.bind(null, env);
  const file = composeFiles[mode];
  const args = ["compose", "-f", file];
  let target: string[] = [];
  let projectName = "";
  let lock: Server | undefined;
  return {
    async acquire(signal: AbortSignal) {
      for (const [check, message] of [
        [
          ["--version"],
          `Docker CLI is unavailable. Install Docker before running stack ${command}.`,
        ],
        [
          ["compose", "version"],
          "Docker Compose is unavailable. Install the Docker Compose plugin.",
        ],
      ] as const) {
        const result = await docker([...check], { signal, timeout: 15_000, capture: true });
        if (result.status !== 0) {
          if (!signal.aborted) console.error(message);
          return result.status;
        }
      }
      // Explicit Docker environment settings already select a stable target. Pin an
      // implicit context so a later `docker context use` cannot redirect cleanup.
      if (!env.DOCKER_CONTEXT && !env.DOCKER_HOST) {
        const context = await docker(["context", "show"], {
          signal,
          timeout: 15_000,
          capture: true,
        });
        if (context.status !== 0) return context.status;
        target = ["--context", context.stdout.trim()];
      }
      const daemon = await docker([...target, "info", "--format", "{{.ID}}"], {
        signal,
        timeout: 15_000,
        capture: true,
      });
      if (daemon.status !== 0) {
        if (!signal.aborted)
          console.error(
            "Docker daemon is unavailable. Check that Docker is running and accessible.",
          );
        return daemon.status;
      }
      const config = await docker([...target, ...args, "config", "--format", "json"], {
        signal,
        capture: true,
        timeout: 15_000,
      });
      if (config.status !== 0) return config.status;
      const project: unknown = JSON.parse(config.stdout);
      if (
        !project ||
        typeof project !== "object" ||
        !("name" in project) ||
        typeof project.name !== "string"
      )
        throw new Error("Docker Compose did not return a project name.");
      projectName = mode === "preview" ? `${project.name}-preview` : project.name;
      args.push("--project-name", projectName);
      const key = createHash("sha256")
        .update(JSON.stringify([daemon.stdout.trim(), projectName]))
        .digest("hex");
      const server = createServer((socket) => socket.destroy());
      try {
        // Linux abstract sockets disappear when the owning process exits, including SIGKILL.
        await new Promise<void>((done, reject) => {
          server.once("error", reject);
          server.listen(`\0prinpo-stack-compose-${key}`, done);
        });
        lock = server;
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EADDRINUSE"))
          throw error;
        console.error(
          `Another Stack ${mode === "dev" ? "development" : mode} session or command is managing Compose project ${projectName}.`,
        );
        return 1;
      }
      return signal.aborted ? Number(signal.reason) : 0;
    },
    async up(signal: AbortSignal) {
      return (
        await docker([...target, ...args, "up", "--wait", "--wait-timeout", "120"], { signal })
      ).status;
    },
    async stop(signal?: AbortSignal) {
      // Target existing resources by name, even if the Compose file changed during a session.
      return (
        await docker(
          [...target, "compose", "--project-name", projectName, "stop", "--timeout", "10"],
          {
            signal,
            timeout: 30_000,
          },
        )
      ).status;
    },
    async release() {
      if (!lock) return;
      const server = lock;
      lock = undefined;
      await new Promise<void>((done, reject) =>
        server.close((error) => (error ? reject(error) : done())),
      );
    },
  };
}

/** Manage infrastructure for one local session, without loading app configuration. */
export function sessionCompose(
  mode: ComposeMode,
  policy: ComposePolicy = "managed",
  env?: NodeJS.ProcessEnv,
) {
  const { enabled } = inspectCompose(mode, policy);
  const project = composeProject(mode, mode, env);
  let started = false;
  return {
    async start(signal: AbortSignal) {
      if (!enabled) return 0;
      const status = await project.acquire(signal);
      if (status || signal.aborted) return status || Number(signal.reason);
      started = true;
      return project.up(signal);
    },
    async stop() {
      try {
        if (!started || policy !== "managed") return 0;
        started = false;
        return await project.stop();
      } finally {
        await project.release();
      }
    },
  };
}

export async function runComposeOperation(
  mode: ComposeMode,
  operation: "up" | "down",
  signal: AbortSignal,
) {
  const { enabled, reason } = inspectCompose(mode);
  if (!enabled) throw new Error(`${reason}. Add it to the application root.`);
  const project = composeProject(mode, `docker ${operation}`);
  try {
    const status = await project.acquire(signal);
    if (status) return status;
    return operation === "up" ? await project.up(signal) : await project.stop(signal);
  } finally {
    await project.release();
  }
}
