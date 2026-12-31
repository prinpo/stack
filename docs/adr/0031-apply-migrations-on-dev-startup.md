# Apply existing migrations once per development session

To avoid running against a stale schema, `stack dev` applies pending [managed migrations](0016-manage-one-database-with-mandatory-production-migrations.md) once on the `development` profile, after Compose readiness and before scripts or app startup. Failure blocks startup. Watched restarts and direct development entries skip migrations.

Other profiles require explicit development migration because they may target shared infrastructure. Set `database: { dev: "manual" }` to opt out without affecting preview or production. Generation and push stay explicit.
