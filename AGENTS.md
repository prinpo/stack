# Working on Stack

Use Bun and the pinned local Vite+ CLI (`bun --bun vp`). Run `bun install --frozen-lockfile` if dependencies are missing or after a manifest or lockfile change. Use `bun install` for intentional dependency updates. From the root, `bun run dev` starts the full-stack example.

Stack source, package tests and installed consumer guides live under `packages/stack/`. Repository release tests live in `tests/`.

## Local tests

- During edits, run `bun --bun vp test run <file>` with optional `-t '<name>'`.
- Before handoff, run `bun run test`, `bun --bun vp check` and affected integration or smoke tests. For subprocesses, fixtures, migrations or packaging, consult the [test inventory](docs/research/test-workflow.md#where-to-look-when-selecting-tests).
- For example changes, run `bun run example:check`. If the example build changes, also run `bun run stack build`.
- For site or static rendering changes, run `bun run site:check` with Chromium. For dashboard changes, run `bun run dashboard:build` before CLI tests and verify the [service archive and image](packages/workers-dashboard/README.md).

## Task-specific guidance

- Architecture changes — check the [relevant decisions](docs/agents/domain.md) and flag conflicts.
- Backend routes or plugins — follow [shared backend setup](packages/stack/docs/consumer/application-patterns.md#shared-backend-setup).
- Initializer or tooling upgrades — follow the [initializer checklist](docs/agents/initializer.md).
- Issues and triage — use the [GitHub conventions](docs/agents/issue-tracker.md).
- Commits and PRs — follow [coding standards](CODING_STANDARDS.md).
