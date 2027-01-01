import { resolve } from "node:path";

import { isFile } from "../files";
import { reservePort } from "../ports";
import { tool } from "./tools";

/** Keep project configuration outside the enforced Vite source root. */
export function frontendArguments(operation: "dev" | "build") {
  const config = ["js", "mjs", "ts", "cjs", "mts", "cts"]
    .map((extension) => `vite.config.${extension}`)
    .find(isFile);
  return [
    tool("vite-plus", "vp"),
    operation,
    resolve("src"),
    ...(config ? ["--config", resolve(config)] : []),
  ];
}

export function frontendEnvironment(env: NodeJS.ProcessEnv) {
  return { ...env, _STACK_VITE_PROJECT_ROOT: process.cwd() };
}

/** Use application-local Vite to evaluate native config functions and custom dev ports. */
async function frontendSettings(env: NodeJS.ProcessEnv) {
  const args = frontendArguments("dev");
  if (!args.includes("--config")) return;
  const { loadConfigFromFile } = (await import(
    Bun.resolveSync("vite", process.cwd())
  )) as typeof import("vite");
  const result = await loadConfigFromFile(
    { command: "serve", mode: env.NODE_ENV ?? "development" },
    args.at(-1),
    process.cwd(),
    "silent",
  );
  return result?.config.server;
}

/** Keep the origin seen by the API in sync with Vite's actual listener. */
export async function frontendListener(env: NodeJS.ProcessEnv, ports: DisposableStack) {
  const server = await frontendSettings(env);
  const bind =
    typeof server?.host === "string" ? server.host : server?.host ? "0.0.0.0" : "localhost";
  const requested = server?.port ?? 5173;
  const { port } = ports.use(reservePort(bind, requested, server?.strictPort));
  const host = ["0.0.0.0", "::"].includes(bind) ? "localhost" : bind;
  const hostname = host.includes(":") && !host.startsWith("[") ? "[" + host + "]" : host;
  return {
    host: bind,
    port,
    args: ["--strictPort", "--port", String(port)],
    origin:
      server?.origin ?? new URL(`${server?.https ? "https" : "http"}://${hostname}:${port}`).origin,
  };
}
