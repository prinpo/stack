# Manage one database with mandatory production migrations

Root `drizzle.config.ts` enables one managed database by default. Applications choose dialect, driver and client lifecycle. Stack's `defineConfig` fixes output at root `migrations/` so Doctor and build can check for committed migrations without evaluating config or connecting. Missing or empty migrations fail readiness, build and production startup.

Package compiled config and complete migrations in `dist/database` without credentials. Keep Drizzle Kit installed for production. After environment validation, apply migrations once through Kit under Bun before app import or traffic, including direct `startServer` and frontend-only startup. Failure blocks startup. Never fall back to schema push. Stack does not serialize concurrent deployments.

Use `stack db` for explicit operations. See [external ownership](0028-allow-explicit-stack-lifecycle-configuration.md), [development migrations](0031-apply-migrations-on-dev-startup.md) and [Drizzle exports](0018-forward-drizzle-through-database-subpaths.md). Lifecycle tests use SQLite with Bun SQL.
