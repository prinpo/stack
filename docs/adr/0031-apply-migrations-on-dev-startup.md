# Apply existing migrations once per development session

After pulling a schema change, developers could start an app against an older database and discover the mismatch only on the first query. Revising [ADR 0016](0016-manage-one-database-with-mandatory-production-migrations.md), `stack dev` applies pending migrations for a managed database on the `development` profile by default. Schema generation and push remain explicit.

Run Kit once after Compose readiness and before [lifecycle scripts](0028-allow-explicit-stack-lifecycle-configuration.md) so seed scripts and every application process see the updated schema. A failed migration blocks startup. Watched restarts and direct development entry points leave migrations alone.

The selected profile can point to shared infrastructure. Other profiles require an explicit migration command. Applications using schema push or a separately managed development database can set `database: { dev: "manual" }` without changing preview or production ownership.
