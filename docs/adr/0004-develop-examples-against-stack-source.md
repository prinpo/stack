# Develop repository examples against Stack source

The private workspace root owns Bun and Vite+ tooling, a single lockfile and the hoisted `node_modules` cache for `packages/*`, `apps/*` and `examples/*`. [Stack](../../packages/stack/package.json) owns the complete framework, pinned integrations, CLI and installed documentation. Keep Blocks in one package with optional React peers and public subpath exports.

The [full-stack example](../../examples/fullstack/README.md) uses `workspace:*` and the linked `stack` binary. The [monorepo generator](../../examples/monorepo/README.md) creates a separate workspace from a local tarball to exercise the installed package.

Use Vite HMR for browser modules and Bun watching for backend changes. Vite’s default config bundler tracks relative imports and externalizes package imports. Import the preset by relative path in the source-linked example so edits to the preset and its helpers restart Vite. Installed applications use the public package export. [Release validation](0012-complete-releases-after-npm-accepts-the-tested-tarball.md) separately tests the installed tarball.
