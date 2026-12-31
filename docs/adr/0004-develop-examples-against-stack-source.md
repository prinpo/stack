# Develop repository examples against Stack source

The root package owns `src/`, dependencies and tooling. Bun workspaces link examples with `file:../..` and the hoisted linker because `workspace:*` failed to link the root. Share the lockfile, tool versions and root `node_modules` cache.

Use Vite HMR for browser modules and Bun watching for backend changes. Vite’s default config bundler tracks relative imports and externalizes package imports. Import the preset by relative path in the source-linked example so edits to the preset and its helpers restart Vite. Installed applications use the public package export. [Release validation](0012-complete-releases-after-npm-accepts-the-tested-tarball.md) separately tests the installed tarball.
