# Keep workspace applications independent

A Bun workspace owns dependency policy, the lockfile and repository tooling. Each app owns its session and can deploy with its production dependencies, including linked packages. Vite watches browser modules. Stack restarts servers on shared runtime changes.

Portless can give each app a public origin independent of listener settings. In full-stack sessions Vite proxies to a private backend. Dev apps explicitly select server variables for Compose and scripts separately. Both selections default to empty.

Ship a Node ESM Vite export because Vite+ plans workspace tasks under Node and cannot load installed TypeScript. Application commands still use Bun.
