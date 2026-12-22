---
title: Upgrade from Stack 0.1.2
description: Migrate generated environment accessors, named URLs, shared packages, Vite+ settings, and production builds.
type: workflow
topics: [migration, workspace, varlock, portless, vite, deployment]
related:
  title: References
  links: [monorepo.md, env.md, auth.md, cli.md, development.md, production.md]
---

# Upgrade from Stack 0.1.2

Upgrade the installed package in place. Keep existing application entries and configuration. The initializer creates new directories only. Plain `stack dev`, ordinary `stack build` and existing deployment layouts remain supported. Portless, workspace tooling and standalone directories are opt-in.

## Update dependencies

1. Set `@prinpo/stack` to the exact release you are upgrading to in each app's `dependencies`, or update the shared default catalog entry if apps use `catalog:`. Include any workspace packages that import Stack.
2. Run `bun install` once at the workspace root or in the standalone app. Keep the root lockfile. Check the installed version with `bunx --no-install stack --version` inside each app.
3. Keep the 0.1.2 toolchain pins if already aligned. Check the [tested manifest](application-patterns.md#packagejson) if Bun, Vite+ or the Vite alias differ. Run `bun --bun vp --version` inside the app to check local tooling.

## Check the server schema

If the server schema declares `APP_ORIGIN`, remove that declaration. Move any intended explicit value into a profile file or deployment environment. Stack now declares this optional HTTP(S) origin. Check code that assumed it was always present.

## Regenerate environment accessors

Skip this step for apps without generated accessors. Keep your schema settings. For example, a server schema at `env/server/.env.schema` can contain the following.

```dotenv
# @generateTsTypes(path=../../src/env-gen/server.ts, exposeEnv=local, icons=false)
# ---

# @public @dynamic
SERVICE_LABEL=shop
```

Run the relevant command inside each app. Explicit generation also refreshes accessors with `auto=false`.

```sh
bunx --no-install stack env codegen --server
bunx --no-install stack env codegen --client
```

Use only the sides with generation configured, or run `bunx --no-install stack env codegen` if all existing schema directories have generators. Keep importing the same local `ENV` module in application code. The generated runtime import now points to `@prinpo/stack/env`. Use Stack's commands for future generation. The native Varlock CLI can restore the old bare import.

If you installed `varlock` solely to resolve `varlock/env` from generated files, remove it from that app's dependencies and rerun `bun install` at the root. Keep direct dependencies used by your own native integrations. Commit regenerated files alongside the manifest and lockfile if you track them.

## Simplify development scripts

Standard server startup, database commands and tools calling `loadServerEnv` load their own configuration. Before dropping an outer `stack env run --server --inject vars -- stack dev` wrapper, check for Compose substitutions and pre/post scripts reading the injected variables directly.

For example, if Compose uses three credentials and a preparation script loads its own environment, merge these options into the existing `stack.config.ts`.

```ts
import { defineConfig } from "@prinpo/stack/config";

export default defineConfig({
  devEnv: {
    compose: ["DEV_POSTGRES_PASSWORD", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"],
  },
  scripts: { dev: { pre: "prepare:dev" } },
});
```

Use your actual server schema keys. Register only scripts present in `package.json`. Add `devEnv.scripts` for names a development script needs in its process environment. Both lists are opt-in and apply to `stack dev` only. Restart the session after editing these settings. See [Compose and script environments](development.md#development-compose-dependencies).

Set the dev script to `"dev": "stack dev"`, or install Portless separately and use `"dev": "portless shop stack dev"`. Give every app its own name. Replace hardcoded browser API addresses with relative paths. For a co-located backend, use `stack({ api: true })` and remove an explicit proxy target pointing at its old fixed port. Keep explicit targets for intentional remote APIs.

## Update URLs and Vite configuration

Use server `ENV.APP_ORIGIN` for links to this app. Under Portless, a process override wins, followed by the named URL. Without Portless, an explicit server value wins over development inference. Keep separate settings for other apps and auth providers. Check [authentication URLs](auth.md#runtime-urls) before changing any callback URLs. Set your public origin explicitly for production or preview when required.

Remove conditional imports that check `process.versions.bun` for Vite+ task planning. A full-stack app can use this configuration for Vite+ task planning under Node and development under Bun. Preserve your other plugins, aliases, test settings and routing options.

```ts
import { stack } from "@prinpo/stack/vite";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [stack({ api: true })],
});
```

Frontend-only apps can use `stack()`. The [workspace guide](monorepo.md) covers sharing packages and live updates. Keep runtime commands on Bun.

## Verify the upgrade

- Run `bunx --no-install stack doctor` in each app. In a workspace, run `bunx --no-install stack doctor --workspace` from a member and review conflicts.
- Run the app's checks and tests. Start the app and verify its API routes, authentication redirects and live updates. In a workspace, run two apps together and edit a shared package to check that both pick up the change. Confirm Compose interpolation and any preparation scripts work with the simplified dev command.
- Rebuild production artifacts from the updated workspace. For [standalone builds](production.md#standalone-directory), move the directory outside the checkout and start it with deployment configuration in a test environment. Check the HTTP endpoint and run `bun run worker --check` for a configured jobs worker. Managed startup can apply migrations, so use a test database.
