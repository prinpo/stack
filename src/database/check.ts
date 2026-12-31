import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { serverEnvPaths } from "../env/paths";
import { loadStaticEnv } from "../env/server";
import { isFile, migrationsDirectory } from "./files";

export async function staticCheckEnv(env: NodeJS.ProcessEnv) {
  const graph = await loadStaticEnv(serverEnvPaths(), {
    values: env,
    profile: env.APP_ENV,
    generate: false,
  });
  return { ...env, __VARLOCK_ENV: JSON.stringify(graph), _VARLOCK_USE_INJECTED_ENV: "1" };
}

type Statement = { type: string; diff?: Record<string, unknown> };

function destructiveChange({ type, diff }: Statement) {
  if (/(^|_)drop_|truncate|alter.*type|recreate_/.test(type)) return true;
  // Kit represents PostgreSQL type changes inside alter_column, including array dimensions.
  return (
    type === "alter_column" &&
    (!diff || ["type", "typeSchema", "dimensions"].some((key) => Object.hasOwn(diff, key)))
  );
}

function checkResult(
  status: "no_changes" | "drift" | "missing_hints" | "error",
  statements: Statement[] = [],
) {
  const changes = statements.map(({ type }) =>
    typeof type === "string" && /^[a-z_]+$/.test(type) ? type : "unknown",
  );
  const rebuild = changes.includes("recreate_table");
  const destructive = statements.some(destructiveChange);
  const reasons = {
    no_changes: "Schema matches the local migration snapshots.",
    drift: `Schema changes require a migration (${changes.join(", ")}).${rebuild ? " Table rebuild." : ""}${destructive ? " Potentially destructive." : ""} Run stack db generate and review the SQL.`,
    missing_hints:
      "Schema changes need rename or creation decisions. Run stack db generate interactively and review the SQL.",
    error:
      "Could not compare the schema with local migrations. Check drizzle.config.ts and run stack db generate --explain for details.",
  };
  return {
    status,
    ready: status === "no_changes",
    changes,
    destructive,
    rebuild,
    reason: reasons[status],
  };
}

/** Never forward arbitrary flags or emit raw schema defaults, credentials or Kit errors. */
export async function checkMigrations(env: NodeJS.ProcessEnv) {
  let scratch: string | undefined;
  try {
    const snapshot = await staticCheckEnv(env);
    if (!existsSync(migrationsDirectory)) scratch = mkdtempSync(join(tmpdir(), "stack-check-"));
    else {
      // Kit compares snapshots alone and could otherwise pass with deleted migration SQL.
      for (const entry of readdirSync(migrationsDirectory)) {
        const dir = join(migrationsDirectory, entry);
        if (isFile(join(dir, "snapshot.json")) && !isFile(join(dir, "migration.sql")))
          return {
            ...checkResult("error"),
            reason:
              "A local snapshot is missing migration.sql. Restore the complete migration folder.",
          };
      }
    }
    const result = Bun.spawnSync(
      [
        process.execPath,
        "--no-env-file",
        "--preload",
        fileURLToPath(import.meta.resolve("varlock/auto-load")),
        fileURLToPath(new URL("./bin.cjs", import.meta.resolve("drizzle-kit"))),
        "generate",
        "--explain",
        "--output",
        "json",
        "--config",
        join(import.meta.dir, "check-config.ts"),
      ],
      {
        env: { ...snapshot, _STACK_CHECK_OUT: scratch ?? migrationsDirectory },
        stdin: "ignore",
        stderr: "ignore",
      },
    );
    const output = JSON.parse(result.stdout.toString().trim().split("\n").at(-1)!);
    if (output.status === "missing_hints") return checkResult("missing_hints");
    if (result.success && output.status === "no_changes") return checkResult("no_changes");
    if (result.success && output.status === "ok" && Array.isArray(output.statements))
      return checkResult("drift", output.statements);
    return checkResult("error");
  } catch {
    return checkResult("error");
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}
