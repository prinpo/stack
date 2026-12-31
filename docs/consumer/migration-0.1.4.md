---
title: Upgrade from Stack 0.1.4 to 0.1.5
description: Review development migrations, move browser-shared code out of server modules and check deployment files.
type: workflow
topics: [migration, database, development, drizzle, frontend, production]
related:
  title: References
  links: [database.md, development.md, frontend.md, cli.md, production.md]
---

# Upgrade from Stack 0.1.4 to 0.1.5

**Check your development database before the first `stack dev`.** With a root `drizzle.config.ts` and existing migrations, Stack now applies pending SQL on the `development` profile. This includes local migration files you have yet to commit. Check the target database and review the SQL, especially if you share data or switch branches.

Update `@prinpo/stack` to `0.1.5` in the app's dependencies or workspace catalog and run `bun install`.

## Check browser imports

The Vite preset now [rejects server runtime imports](frontend.md#browser-import-protection) in development and production. Run a build to check lazy routes too. Move browser-shared schemas and constants out of `src/server/` and `*.server.*`. Split mixed re-exports, use `import type` for the Eden contract and import generated public configuration from the client schema.

## Check runtime files

Server builds now copy only the local files Bun loads from HTTP and worker entries. If your app reads templates, files or modules by path, [package those files explicitly](production.md#build-contract). Standalone builds also drop the root `src` symlink. Update paths relative to the working directory to use `dist/server/src` for packaged modules and `dist/client` for public assets. Test the standalone directory outside your checkout.

Standalone builds now select Stack dependencies from deployed imports. Declare your own runtime packages in `dependencies`. If you supply plugins or separate runtime scripts after building, use [`stack build --standalone-full`](production.md#standalone-directory). Check the new `Standalone` row for deployment size.

## Remove the migration hook

If a `stack.config.ts` entry exists solely to run `stack db migrate`, remove that registration. For example, remove the following registration if it is your only lifecycle script.

```ts
export default defineConfig({
  scripts: { dev: { pre: "db:migrate" } },
});
```

Keep unrelated settings and scripts. You can delete `stack.config.ts` if it is now empty. Remove the matching `"db:migrate": "stack db migrate"` script from `package.json` if nothing else calls it.

If your hook also seeds data, keep the hook and remove only the migration command. For example, change `"prepare:dev": "stack db migrate && bun scripts/seed.ts"` to `"prepare:dev": "bun scripts/seed.ts"`. Stack waits for Compose, applies migrations, runs `dev.pre`, then launches the app. A migration failure stops the session before the hook or app runs.

## Keep manual control when needed

If you use `db push`, need to provision the database in a hook before migrating, or want to review each application of SQL, merge this setting into `stack.config.ts` before starting development.

```ts
import { defineConfig } from "@prinpo/stack/config";

export default defineConfig({
  database: { dev: "manual" },
});
```

This preserves managed preview and production migrations. Keep `database: "external"` if you already own the entire lifecycle. If your old hook targets a different profile or runs custom migration logic, review it before removing it. Profiles selected through `--env` or `APP_ENV` other than `development` still require an explicit command such as `stack db migrate --env staging`.

## Verify the upgrade

Run `bunx --no-install stack doctor --json` to inspect `database.dev` and the local migration count. Start `bunx --no-install stack dev` and look for `Database: migrations complete` before the app starts. An empty migration directory skips this step. Watched restarts skip it too. After adding migrations during a session, restart the command or run `stack db migrate` yourself.

Stack never generates or pushes schema changes during startup. See [migration ownership](database.md#migration-ownership-and-diagnostic-boundaries) before adopting a database previously created with `db push`.
