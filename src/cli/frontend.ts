import { resolve } from "node:path";

import { isFile } from "../files";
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
    "--configLoader",
    "runner",
    ...(config ? ["--config", resolve(config)] : []),
  ];
}

export function frontendEnvironment(env: NodeJS.ProcessEnv) {
  return { ...env, _STACK_VITE_PROJECT_ROOT: process.cwd() };
}

/** Use application-local Vite to evaluate native config functions and custom dev ports. */
export async function frontendOrigin(env: NodeJS.ProcessEnv) {
  const args = frontendArguments("dev");
  if (!args.includes("--config")) return "http://localhost:5173";
  const { loadConfigFromFile } = (await import(
    Bun.resolveSync("vite", process.cwd())
  )) as typeof import("vite");
  const result = await loadConfigFromFile(
    { command: "serve", mode: env.NODE_ENV ?? "development" },
    args.at(-1),
    process.cwd(),
    "silent",
    undefined,
    "runner",
  );
  const server = result?.config.server;
  if (server?.origin) return server.origin;
  const host =
    typeof server?.host === "string" && !["0.0.0.0", "::"].includes(server.host)
      ? server.host
      : "localhost";
  const hostname = host.includes(":") && !host.startsWith("[") ? "[" + host + "]" : host;
  return new URL(`${server?.https ? "https" : "http"}://${hostname}:${server?.port ?? 5173}`)
    .origin;
}
