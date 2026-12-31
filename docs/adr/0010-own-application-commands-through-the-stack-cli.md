# Own application commands through the Stack CLI

Ship a local `stack` executable to coordinate application workflows. Run delegated JavaScript tools with Bun. Keep CLI imports separate from runtime modules and hand production off without ongoing supervision. Frontend-only apps use a lightweight Bun server.

Keep `APP_ENV` profiles, `NODE_ENV` behavior and Vite modes distinct. Separate `dist/client` and `dist/server`. Publish `dist/manifest.json` only after a successful build so startup needs neither sources nor guesses about stale files. [Lifecycle configuration](0028-allow-explicit-stack-lifecycle-configuration.md) can override conventions.
