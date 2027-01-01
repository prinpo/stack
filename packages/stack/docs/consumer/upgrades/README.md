---
title: Upgrade Stack
description: Find the changes between two Stack releases, install the target once and verify your app.
type: index
topics: [upgrades, migration, workspace, deployment]
related:
  title: Checks and deployment
  links: [../cli.md, ../monorepo.md, ../database.md, ../production.md]
---

# Upgrade Stack

**Crossing 0.2.0? Before the first `stack dev`, check your development database and pending SQL.** Managed development now applies existing migrations, including uncommitted files. Choose manual mode first if you need to review or provision the database yourself.

Pause inline General Translation uploads before crossing 0.2.0. Follow the GT 12 steps in the 0.2.0 guide before resuming CI.

## Choose your steps

1. Check `bunx --no-install stack --version` in each app. Use the upgrade index for your **target** release.
2. Read every row **after** your installed version **through** the target, oldest first. Read all applicable warnings before running commands.
3. Set `@prinpo/stack` to the exact target in each app and shared package that imports it, or update the workspace catalog. Run `bun install` once at the workspace or app root. Keep the lockfile. Skip intermediate installs and `stack init`.
4. Apply the relevant changes in order, then run the checks below.

| Target            | Changes to review                                                                                                                                    |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| [0.1.1](0.1.1.md) | Check detected services and move the browser entry and generated modules under `src/`.                                                               |
| [0.1.2](0.1.2.md) | Rebuild deployment artifacts for the new manifest.                                                                                                   |
| [0.1.3](0.1.3.md) | Check `APP_ORIGIN`, regenerate accessors and review development scripts.                                                                             |
| 0.1.4             | No action. Workspace diagnostics now agree with initialization.                                                                                      |
| [0.2.0](0.2.0.md) | Check Bun and Vite+ pins, GT uploads, Auth schema, listener ports, dev migrations, [worker rollout](0.2.0.md#upgrade-bullmq-workers) and deployment. |

For example, from 0.1.2 to 0.2.0, install only 0.2.0 and follow the 0.1.3 and 0.2.0 guides.

## Verify once at the target version

- Confirm `bunx --no-install stack --version` and run `bunx --no-install stack doctor` in each app. In a workspace, run `bunx --no-install stack doctor --workspace` from a member and resolve conflicts.
- On 0.2.0, run `bunx --no-install stack upgrade --check --json`. Review generator consistency and deployment findings in each app.
- Run the app's checks and tests. Rebuild with `bunx --no-install stack build` or, for [standalone deployments](../production.md#standalone-directory), `bunx --no-install stack build --standalone`. A plain build clears `dist/standalone/`.
- For standalone deployments, move `dist/standalone/` outside the checkout. Use a test database because managed startup can apply migrations. Check HTTP with `bun run start` and worker initialization with `bunx --no-install stack worker --check` where applicable. Verify live worker reporting separately.
- Once you have checked migration ownership and the database target, start development. Check Compose, preparation scripts, API routes, authentication redirects and live updates. For shared code, edit a package while running two apps and check both.
