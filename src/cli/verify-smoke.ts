import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";

import type { VerifiedArtifact } from "./verify-artifact";

import { clientFiles } from "../client-files";
import { stopProcessGroup } from "../processes";

function loopbackPort() {
  using probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  return probe.port;
}

async function selectAsset(root: string, requested: string | boolean | undefined) {
  const directory = join(root, "dist/client");
  let first: string | undefined;
  if (existsSync(directory)) {
    for await (const name of clientFiles(directory)) {
      if (/\.(?:br|gz|html)$/i.test(name)) continue;
      const path = "/" + name;
      if (requested === path || (!requested && /\.(?:css|js)$/.test(name))) return path;
      first ??= path;
    }
  }
  if (requested) throw new Error("--asset must name a packaged public file, e.g. /logo.svg.");
  return first;
}

async function probeHttp(
  origin: string,
  path: string,
  asset: string | undefined,
  cwd: string,
  signal: AbortSignal,
) {
  const request = (path: string, accept = "*/*") =>
    fetch(origin + path, {
      redirect: "manual",
      signal,
      headers: { "Accept-Encoding": "identity", Accept: accept },
    });
  while (true) {
    signal.throwIfAborted();
    const response = await request(path, "text/html, application/json;q=0.9, */*;q=0.8").catch(
      () => undefined,
    );
    if (!response) {
      await Bun.sleep(75);
      continue;
    }
    await response.body?.cancel();
    if (!response.ok)
      throw new Error(`Smoke HTTP check returned ${response.status}. Specify a successful --path.`);
    break;
  }
  if (!asset) return;
  const response = await request(asset.split("/").map(encodeURIComponent).join("/"));
  const expected = await readFile(join(cwd, "dist/client", asset));
  if (!response.ok || !expected.equals(await response.bytes()))
    throw new Error(`Smoke asset did not match packaged bytes: ${asset}`);
}

async function run(
  cwd: string,
  env: NodeJS.ProcessEnv,
  args: string[],
  probe?: (signal: AbortSignal) => Promise<void>,
) {
  const label = `Smoke stack ${args[0]}`;
  // Bun wraps start with the packaged prestart/poststart scripts and forwards
  // SIGTERM. Worker readiness must bypass all implicit worker scripts.
  const command = probe ? ["run", "start"] : ["node_modules/.bin/stack", ...args];
  const child = spawn(process.execPath, ["--no-env-file", "--no-install", ...command], {
    cwd,
    env,
    detached: true,
    stdio: "ignore",
  });
  const exited = once(child, "exit");
  const controller = new AbortController();
  const interrupt = () => controller.abort(new Error(`${label} interrupted.`));
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  const timeout = setTimeout(() => controller.abort(new Error(`${label} timed out.`)), 20_000);
  const cancelled = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(controller.signal.reason), {
      once: true,
    });
  });
  try {
    const completed = exited.then(([status, signal]) => {
      if (probe || status !== 0)
        throw new Error(
          `${label} exited with ${signal ?? status}${probe ? " before HTTP verification completed" : ""}.`,
        );
    });
    await Promise.race([completed, cancelled, ...(probe ? [probe(controller.signal)] : [])]);
  } finally {
    clearTimeout(timeout);
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
    controller.abort();
    await stopProcessGroup(child, "SIGTERM", 5_000, !!probe);
  }
  if (probe) {
    const [status, signal] = await exited;
    if (signal !== "SIGTERM" && status !== 0 && status !== 143)
      throw new Error(`Smoke SIGTERM shutdown failed (${signal ?? status}).`);
  }
}

/** Run only on explicit request. The application receives no ambient deployment credentials. */
export async function smokeStandalone(
  root: string,
  artifact: VerifiedArtifact,
  values: Record<string, string | boolean>,
  args: string[],
) {
  if (artifact.migrations && !values["allow-migrations"])
    throw new Error(
      "Smoke startup can apply migrations. Use --allow-migrations only with a disposable database.",
    );
  const name = values.command && String(values.command);
  if (name && !artifact.commands.includes(name))
    throw new Error("Unknown standalone smoke command.");
  if (!artifact.http && (values.path || values.asset))
    throw new Error("No HTTP entry for smoke checks.");
  const path = String(values.path ?? "/");
  if (!path.startsWith("/") || path.startsWith("//"))
    throw new Error("--path must be an HTTP path.");
  const asset = artifact.http ? await selectAsset(root, values.asset) : undefined;
  let overrides: Record<string, string> = {};
  if (values["smoke-env"]) {
    const text = await readFile(String(values["smoke-env"]), "utf8");
    try {
      overrides = z.record(z.string(), z.string()).parse(JSON.parse(text));
    } catch {
      throw new Error("--smoke-env must contain a JSON object of string values.");
    }
  }
  const home = await mkdtemp(join(tmpdir(), "stack-verify-"));
  const cwd = join(home, "deployment");
  const checks: string[] = [];
  try {
    await cp(root, cwd, { recursive: true, verbatimSymlinks: true });
    const port = loopbackPort();
    const env = {
      ...overrides,
      HOME: home,
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      HOST: "127.0.0.1",
      PORT: String(port),
      APP_ENV: "test",
      NODE_ENV: "production",
      VARLOCK_TELEMETRY_DISABLED: "1",
    };
    if (artifact.http) {
      await run(cwd, env, ["start"], (signal) =>
        probeHttp(`http://127.0.0.1:${port}`, path, asset, cwd, signal),
      );
      checks.push("http", ...(asset ? ["asset"] : []), "shutdown");
    }
    if (artifact.worker) {
      await run(cwd, env, ["worker", "--check"]);
      checks.push("worker");
    }
    if (name) {
      await run(cwd, env, ["run", name, "--", ...args]);
      checks.push("command");
    }
    return checks;
  } finally {
    await rm(home, { force: true, recursive: true });
  }
}
