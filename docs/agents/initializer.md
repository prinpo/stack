# Initializer checklist

The initializer installs its own published Stack version. Packaging strips dev dependencies, so keep `packages/stack/src/cli/init/toolchain.json` aligned with root `package.json`. Run `bun run initializer:check` on tooling upgrades.

When upgrading Vite+:

1. Compare the installed editor generator with upstream `packages/cli/src/utils/editor.ts` at the matching version. Investigate checksum changes or a missing generator before updating the baseline.
2. Review Stack's copies in `packages/stack/src/cli/init/editors/`. Preserve attribution, the MIT notice, local Bun tooling and application-owned lint policy. Omit the global VS Code script runner.
3. Record the reviewed version and checksum in `review.json`. Rerun `bun run initializer:check` and `bun run package:check` to validate the installed starter.
