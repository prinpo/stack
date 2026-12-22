# Keep workspace applications independent

A Bun workspace owns dependency policy, the lockfile and repository tooling. Extending ADRs 0022 and 0029, initialization respects that ownership and offers frontend, backend and full-stack entries. Each app owns its development session and can deploy a standalone directory containing its installed production dependencies, including linked workspace packages.

Portless can supply one public origin per app. In a full-stack session Vite owns that listener and proxies requests to a private backend port. Stack exposes the public origin separately from the listener settings so a server can build links without relying on forwarded headers. Vite watches browser modules and Stack restarts server processes when a shared runtime dependency changes.

Vite+ plans workspace tasks under Node, which cannot import Stack's TypeScript from an installed package. The Vite export therefore includes a Node ESM build for configuration loading. This narrows ADR 0011's source distribution decision. Application commands and runtime code still use Bun.

Extending ADRs 0015 and 0028, apps can explicitly select server variables for development Compose and lifecycle scripts independently. The default remains empty. This avoids passing a whole server environment through the development session just to interpolate a few Compose settings.
