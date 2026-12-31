# Allow explicit Stack lifecycle configuration

Optional root `stack.config.ts` overrides conventions when applications share infrastructure or need lifecycle scripts. Use one Zod schema for typed `defineConfig`, Doctor and the v3 build manifest. Rebuild older artifacts. Keep deployment values in Varlock.

- **Compose.** Dev and preview independently select [managed](0015-manage-development-compose-through-stack-dev.md) (default), `start-only` or `external`. Managed and start-only lock the project and wait for readiness. Only managed stops services, including after partial startup. External skips Compose.
- **Database.** External ownership skips automatic checks, packaging and migrations. Explicit commands remain available. Direct production startup honors ownership from the manifest for builds or local config for source.
- **Dev and preview.** Run registered package scripts once per session. Run `pre` after readiness and [development migrations](0031-apply-migrations-on-dev-startup.md). Compose or migration failure skips both scripts. A failed `pre` blocks launch. Run `post` after app shutdown, including cleanup after a failed `pre`, before Compose teardown. Preserve earlier failures and interrupts.
- **Build and launch.** Run build scripts around artifact creation. Publish the manifest only on success. CLI start and worker run manifest `pre` before handoff. Failure blocks startup. Direct Bun launches and worker checks skip scripts.
