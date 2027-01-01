import { isFile } from "../files";

export const authConfig = "src/server/auth/config.ts";
export const authSchema = "src/server/database/auth.generated.ts";
export function inspectAuth(configPath?: string, schema = authSchema) {
  const config = configPath ?? authConfig;
  const enabled = isFile(config);
  const schemaPresent = isFile(schema);
  const ready = enabled ? schemaPresent : configPath === undefined;
  return {
    enabled,
    ready,
    schemaPresent,
    freshness: ready ? "not_checked" : "missing",
    config,
    schema,
    reason: !enabled
      ? ready
        ? `Missing ${config}; Auth Block is optional`
        : `Missing auth config ${config}. Check --auth-config.`
      : ready
        ? `Found ${config} and ${schema}`
        : `Missing ${schema}; run stack auth generate (custom paths require an explicit auth check)`,
  };
}

export function authMigrationAdvice(managed: boolean) {
  return managed
    ? "Run stack db generate and review the SQL migration."
    : "Review the schema changes and apply them through your application’s external migration workflow.";
}
