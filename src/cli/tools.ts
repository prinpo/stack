import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { spawnBunProcess, stopProcessGroup as stop } from "../processes";
import { type Area, forwardLines, labeledEnvironment } from "./output";

export { stop };

/** Resolve the installed package's executable, including packages with private manifests. */
export function tool(name: string, executable: string) {
  let directory: string;
  try {
    directory = dirname(
      name === "vite-plus"
        ? createRequire(resolve("package.json")).resolve(name)
        : Bun.resolveSync(name, import.meta.dir),
    );
  } catch {
    throw new Error(
      `Missing ${name}. Install the application's development tooling before running this command.`,
    );
  }
  while (true) {
    const path = resolve(directory, "package.json");
    if (existsSync(path)) {
      const manifest = JSON.parse(readFileSync(path, "utf8"));
      if (manifest.name === name) {
        const bin = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.[executable];
        if (bin) return resolve(directory, bin);
        break;
      }
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  throw new Error(`Installed ${name} has no ${executable} executable.`);
}

export function spawnBun(
  args: string[],
  env: NodeJS.ProcessEnv,
  stdout: "inherit" | "ignore" = "inherit",
  area?: Area,
  ipc = false,
) {
  const child = spawnBunProcess(args, area ? labeledEnvironment(env) : env, [
    "inherit",
    area && stdout === "inherit" ? "pipe" : stdout,
    area ? "pipe" : "inherit",
    ...(ipc ? ["ipc" as const] : []),
  ]);
  if (area && child.stdout) forwardLines(child.stdout, process.stdout, area);
  if (area && child.stderr) forwardLines(child.stderr, process.stderr, area, true);
  return child;
}

export async function runBunStatus(
  args: string[],
  env: NodeJS.ProcessEnv,
  stdout: "inherit" | "ignore" = "inherit",
  area?: Area,
) {
  const child = spawnBun(args, env, stdout, area);
  const onInterrupt = () => {
    void stop(child);
  };
  process.on("SIGINT", onInterrupt);
  process.on("SIGTERM", onInterrupt);
  try {
    const status = await new Promise<number>((done, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => done(code ?? (signal === "SIGINT" ? 130 : 143)));
    });
    return status;
  } finally {
    process.off("SIGINT", onInterrupt);
    process.off("SIGTERM", onInterrupt);
  }
}

export async function runBun(...args: Parameters<typeof runBunStatus>) {
  const status = await runBunStatus(...args);
  if (status !== 0) process.exit(status);
}
