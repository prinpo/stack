# Use Vite+ and Bun with a single public origin

Use local Vite+ for browser development and builds, Bun for Elysia and the [Stack CLI](0010-own-application-commands-through-the-stack-cli.md) for orchestration. The Vite preset combines React, configurable TanStack file routes and an optional API proxy. Code-based routes remain available.

One origin lets Eden Treaty use the browser origin and a type-only server import. Vite proxies `/api` in development. In production the optional Elysia serving plugin handles assets and SPA deep links while preserving API 404s. Keep the asset directory and API prefix configurable. Separate deployments use an explicit client origin.
