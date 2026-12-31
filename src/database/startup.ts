import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import type { DatabasePolicy } from "../config/schema";

import { readStackConfig } from "../config/load";
import { assertStartupAllowed } from "../startup-guard";
import { builtDatabase, databaseConfig, inspectDatabase } from "./files";
import { runDevelopmentMigration, runKit } from "./kit";

async function productionDatabase(built: boolean) {
  if (built) return builtDatabase();
  const { config } = await readStackConfig();
  const database = inspectDatabase(config.database);
  return database.enabled ? database : false;
}

export async function hasProductionDatabase() {
  return !!(await productionDatabase(process.env._STACK_DATABASE_BUILT === "1"));
}

export async function validateSourceDatabaseConfig() {
  const { default: native } = await import(pathToFileURL(resolve(databaseConfig)).href);
  if (native.out !== "./migrations" && native.out !== "migrations")
    throw new Error('Database config must use out: "./migrations".');
}

/** Once per CLI session, before scripts and watched processes can use the database. */
export async function migrateDevelopmentDatabase(
  policy: DatabasePolicy | undefined,
  env: NodeJS.ProcessEnv,
) {
  const database = inspectDatabase(policy);
  if (database.dev !== "migrate" || !database.count) return;
  if (env.APP_ENV !== "development") {
    console.error(
      `Database: skipping automatic migrations outside development. To apply, run stack db migrate --env ${env.APP_ENV}`,
    );
    return;
  }
  console.error("Database: applying development migrations");
  await runDevelopmentMigration(env);
  console.error("Database: migrations complete");
}

/** Startup gate shared by backend and frontend-only production serving. */
export async function migrateProductionDatabase(signal?: AbortSignal) {
  assertStartupAllowed();
  const built = process.env._STACK_DATABASE_BUILT === "1";
  const database = await productionDatabase(built);
  if (!database) return;
  if ("ready" in database && !database.ready) throw new Error(database.reason);
  const config = "config" in database ? resolve(database.config) : resolve(databaseConfig);
  if (!built) await validateSourceDatabaseConfig();
  // A signal during configuration loading would otherwise miss Kit’s signal handlers.
  signal?.throwIfAborted();
  console.error("Database: applying committed migrations");
  await runKit(["migrate", "--config", config]);
  console.error("Database: migrations complete");
}
