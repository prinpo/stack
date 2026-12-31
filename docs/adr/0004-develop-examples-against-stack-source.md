# Develop repository examples against Stack source

The root package owns `src/`, dependencies and tooling. Bun workspaces link examples with `file:../..` and the hoisted linker because `workspace:*` failed to link the root. Share the lockfile, tool versions and root `node_modules` cache.

Use Vite HMR, its config runner for plugin changes, and Bun watching for backend changes. Live source links give immediate feedback. [Release validation](0012-complete-releases-after-npm-accepts-the-tested-tarball.md) separately tests the installed tarball.
