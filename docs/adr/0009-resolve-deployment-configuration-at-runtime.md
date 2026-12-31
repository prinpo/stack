# Resolve deployment configuration at runtime

Build reusable browser and server artifacts without deployment credentials. Varlock validates static values at build time. Static values cannot depend on dynamic ones. Keep secrets dynamic and resolve deployment values at startup. Applications own optional providers and credentials.

- **Server.** Disable Bun dotenv loading. Validate Stack's connection defaults and application schemas before importing app code or listening. Reuse validated CLI snapshots to avoid duplicate provider calls. Restart instances to rotate values.
- **Client.** Keep client and server schemas separate. Require explicit public metadata for every client value, including imports. Determine exposure and static/dynamic classification without resolving runtime values. Reject ambiguous classification.
- **HTML.** Hydrate public dynamic values before modules run, without an extra request. Vite resolves them locally during development, using server connection settings only for proxying. Production uses the active profile and a separate client snapshot. Prepare the shell once in memory with Bun HTMLRewriter. Serve it uncached at root, index and SPA paths without modifying artifacts.
- **Secrets.** With `@redact=false` and `@preventLeaks=false`, applications must keep secrets out of logs and responses.

Use pinned Varlock internals for static graph selection and exposure checks, with regression tests. Package-manager patches do not propagate to consumers. Use `@rollup/plugin-replace` for static browser reads. Varlock owns parsing, resolution, validation and hydration.
