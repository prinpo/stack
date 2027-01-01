import { SQL } from "bun";
import { Database } from "bun:sqlite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { loadServerEnv } from "../env/server";
import { databaseConfig, isFile, migrationsDirectory } from "./files";

type Entry = { name?: string | null; hash: string };

function identifier(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}

function sqliteHistory(url: string, table: string) {
  const file = url.replace(/^(?:sqlite:\/\/|file:)/, "");
  if (!isFile(file) || /[?#]/.test(file)) throw new Error("Expected an existing SQLite file.");
  const db = new Database(file, { readonly: true });
  try {
    const found = db
      .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? COLLATE NOCASE")
      .get(table);
    const entries = found
      ? db.query<Entry, []>(`SELECT * FROM ${identifier(table)} ORDER BY id`).all()
      : null;
    return { target: basename(file), entries };
  } finally {
    db.close();
  }
}

async function postgresHistory(url: string, schema: string, table: string) {
  const target = new URL(url);
  if (!["postgres:", "postgresql:"].includes(target.protocol))
    throw new Error("Expected a PostgreSQL URL.");
  const db = new SQL(url, { max: 1, connectionTimeout: 5 });
  try {
    const relation = `${identifier(schema)}.${identifier(table)}`;
    const entries = await db.begin("read only", async (tx) => {
      const [row] = await tx`SELECT to_regclass(${relation}) IS NOT NULL AS present`;
      if (!row.present) return null;
      return await tx.unsafe<Entry[]>(`SELECT * FROM ${relation} ORDER BY id`);
    });
    return { target: target.host + target.pathname, entries };
  } finally {
    await db.close();
  }
}

async function databaseStatus() {
  await loadServerEnv({ client: false });
  const { default: config } = await import(pathToFileURL(resolve(databaseConfig)).href);
  const { dialect, dbCredentials, migrations } = config;
  if (
    config.driver ||
    !dbCredentials?.url ||
    !["sqlite", "postgresql"].includes(dialect) ||
    resolve(config.out) !== resolve(migrationsDirectory)
  )
    throw new Error("Unsupported database configuration.");

  const files = existsSync(migrationsDirectory)
    ? readMigrationFiles({ migrationsFolder: migrationsDirectory })
    : [];
  const table = migrations?.table ?? "__drizzle_migrations";
  const { target, entries } =
    dialect === "sqlite"
      ? sqliteHistory(dbCredentials.url, table)
      : await postgresHistory(dbCredentials.url, migrations?.schema ?? "drizzle", table);
  const local = files.map((file) => file.name);
  const applied = (entries ?? []).flatMap((row) =>
    typeof row.name === "string" && row.name ? [row.name] : [],
  );
  const hashes = new Map((entries ?? []).map((row) => [row.name, row.hash]));
  const missingLocal = applied.filter((name) => !local.includes(name));
  const modified = files
    .filter((file) => hashes.has(file.name) && hashes.get(file.name) !== file.hash)
    .map((file) => file.name);
  const unnamed = (entries?.length ?? 0) - applied.length;
  const history = !entries ? "missing" : !entries.length ? "empty" : unnamed ? "legacy" : "present";
  const pending = unnamed ? null : local.filter((name) => !hashes.has(name));
  const guidance =
    history !== "present" || missingLocal.length || modified.length
      ? "Verify the target and back it up. For an existing schema, compare a disposable copy with your migrations and reconcile a baseline before enabling managed migrations. Never replay initial SQL or mark migrations applied blindly."
      : "Review pending SQL before applying migrations. History alone does not verify the live schema.";
  return {
    dialect,
    target,
    local,
    applied,
    pending,
    history,
    missingHistory: !entries?.length,
    unnamed,
    missingLocal,
    modified,
    guidance,
  };
}

export type DatabaseStatus = Awaited<ReturnType<typeof databaseStatus>>;

// Keep provider, driver and application output separate from the sanitized report.
if (import.meta.main) {
  process.send?.({ databaseStatus: await databaseStatus() });
  process.disconnect?.();
}
