import { resolve } from "node:path";

import { readBuildManifest } from "../build-manifest";
import { runtimeFile } from "../runtime-files";
import { duration } from "../timeouts";
import { environment, profileArgs } from "./options";
import { declaredEntry } from "./scripts";

export const probeArgs = {
  ...profileArgs,
  entry: { type: "string", description: "Name of a built standalone.entries module" },
  "timeout-ms": { type: "string", description: "Overall deadline in milliseconds (default 10000)" },
  json: { type: "boolean", description: "Print a machine-readable report" },
} as const;

export function probeFile(path: string | boolean | undefined, entry: string | boolean | undefined) {
  if (typeof entry === "string" && !path) {
    const file = declaredEntry(readBuildManifest().config.standalone, entry);
    if (file) return runtimeFile(file, "dist/server");
  }
  if (typeof path === "string" && !entry) return resolve(path);
  throw new Error("Provide one module path or a declared --entry.");
}

type Failure = { ok: false; error: "timeout" | "unavailable" };

// Application code, validators and providers can log, block during import or
// leave open handles. Only accept the probe result over a private IPC channel.
export async function runProbe<T>(
  script: string,
  file: string,
  values: Record<string, string | boolean>,
): Promise<T | Failure> {
  const timeoutMs = duration(Number(values["timeout-ms"] ?? 10000), "--timeout-ms");
  const env = environment(typeof values.env === "string" ? values.env : undefined, "production");
  let report: T | Failure = { ok: false, error: "unavailable" };
  const child = Bun.spawn([process.execPath, "--no-env-file", script, file], {
    env,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    ipc(message, process) {
      if (message && Object.hasOwn(message, "stackProbe")) {
        report = message.stackProbe;
        process.kill("SIGKILL");
      }
    },
  });
  const timer = setTimeout(() => {
    report = { ok: false, error: "timeout" };
    child.kill("SIGKILL");
  }, timeoutMs);
  try {
    await child.exited;
    return report;
  } finally {
    clearTimeout(timer);
  }
}

export async function sendProbe(read: (file: string) => Promise<unknown>) {
  try {
    const file = process.argv[2];
    if (file.startsWith(resolve("dist/server") + "/")) process.env._STACK_DATABASE_BUILT = "1";
    const stackProbe = await read(file);
    process.send!({ stackProbe });
  } catch {
    process.exit(1);
  }
}
