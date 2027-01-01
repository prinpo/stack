import { fileURLToPath } from "node:url";

import { spawnBunProcess, stopProcessGroup } from "../processes";
import { databaseConfig } from "./files";

/** Execute the pinned native CLI with one inherited, validated environment snapshot. */
export async function runKit(args: string[], env: NodeJS.ProcessEnv = process.env) {
  return executeKit(
    args,
    { ...env, _VARLOCK_USE_INJECTED_ENV: "1" },
    import.meta.resolve("varlock/auto-load"),
  );
}

/** Resolve credentials inside Kit so the dev supervisor and its other children never inherit them. */
export function runDevelopmentMigration(env: NodeJS.ProcessEnv) {
  return executeKit(
    ["migrate", "--config", databaseConfig],
    env,
    import.meta.resolve("./dev-migrate.ts"),
  );
}

async function executeKit(args: string[], env: NodeJS.ProcessEnv, preload: string) {
  const child = spawnBunProcess(
    [
      "--preload",
      fileURLToPath(preload),
      fileURLToPath(new URL("./bin.cjs", import.meta.resolve("drizzle-kit"))),
      ...args,
    ],
    env,
  );
  let interrupted = 0;
  let stopping: Promise<void> | undefined;
  const interrupt = (signal: NodeJS.Signals) => {
    interrupted = signal === "SIGINT" ? 130 : 143;
    stopping ??= stopProcessGroup(child, signal);
  };
  const sigint = () => interrupt("SIGINT");
  const sigterm = () => interrupt("SIGTERM");
  process.on("SIGINT", sigint);
  process.on("SIGTERM", sigterm);
  try {
    const status = await new Promise<number>((done, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => done(code ?? (signal === "SIGINT" ? 130 : 143)));
    });
    if (interrupted || status !== 0) {
      process.exitCode = interrupted || status;
      throw new Error(
        `Database command failed (${interrupted || status}). See Drizzle Kit diagnostics above.`,
      );
    }
  } finally {
    process.off("SIGINT", sigint);
    process.off("SIGTERM", sigterm);
    await stopping;
  }
}
