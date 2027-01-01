# Stack

Stack is a Bun application framework that combines Elysia, Eden, React, TanStack Router, TanStack Query, Varlock, Drizzle, Better Auth, BullMQ and evlog. Its Blocks ship together as [`@prinpo/stack`](packages/stack/README.md).

Create an application with Bun and Git installed.

```sh
bunx @prinpo/stack init my-app
cd my-app
bun run dev
```

See the [consumer guides](packages/stack/docs/consumer/README.md), [capability map](packages/stack/docs/consumer/capabilities.md) and [upgrade checklist](packages/stack/docs/consumer/upgrades/README.md). From 0.2.0, managed development can apply pending SQL, including uncommitted migrations.

## Work on Stack

The private workspace root owns the Bun lockfile, hoisted installation, Vite+ commands and release tooling. [Stack](packages/stack/) owns the published source, CLI, generated assets, package tests and installed guides. The [site](apps/site/README.md) builds the landing page and documentation with Stack’s [static generation API](packages/stack/docs/consumer/static-pages.md). The [workers dashboard](packages/workers-dashboard/README.md) shares its UI with the CLI and ships a read-only service for native BullMQ and Stack queues through npm and Docker. The [full-stack example](examples/fullstack/README.md) runs against the linked package and uses Docker Compose for Redis.

```sh
bun install --frozen-lockfile
bun run dev
```

Run `bun run stack doctor --workspace` to check the workspace, `bun run test` for fast feedback and `bun --bun vp check` for formatting, lint and types. Use `bun run test:integration` for subprocess and service coverage and `bun run test:smoke` for the installed package. The [monorepo example](examples/monorepo/README.md) creates an independent workspace from a local tarball.

See the [contributor instructions](AGENTS.md), [architecture decisions](docs/agents/domain.md), [release guide](docs/releases.md) and [third-party notices](packages/stack/src/THIRD_PARTY_NOTICES.md).
