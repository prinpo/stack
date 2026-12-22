---
title: Run Stack apps in a Bun workspace
description: Set up independent apps, share source, use named development URLs, and deploy one workspace member.
type: workflow
topics: [workspace, bun, portless, vite, deployment]
related:
  title: References
  links:
    [migration-0.1.2.md, application-patterns.md, cli.md, development.md, env.md, production.md]
---

# Run Stack apps in a Bun workspace

Use one Bun workspace for dependency management. Give each application its own Stack entries, environment schemas and development command. For existing apps, start with the [migration from 0.1.2](migration-0.1.2.md).

## Workspace root

Start with this root `package.json` or merge the relevant settings into the existing manifest. The catalog pins shared tools and UI peers. Each consumer declares its own dependencies.

```json
{
  "private": true,
  "workspaces": ["apps/*", "packages/*"],
  "catalog": {
    "react": "19.3.1",
    "react-dom": "19.3.1",
    "vite": "npm:@voidzero-dev/vite-plus-core@8.3.8001",
    "vite-plus": "1.8.0"
  },
  "overrides": { "vite": "catalog:" }
}
```

You can also put the exact `@prinpo/stack` release in the default catalog. In that case run the same release of the initializer. Keep Git, hooks, editor policy, dependency overrides and `bun.lock` at the root. Stack extends a root `tsconfig.base.json` or `tsconfig.json` when present. For shared lint and format rules see [Vite+ workspace configuration](application-patterns.md#new-project-setup).

Run [workspace doctor](cli.md#structural-diagnosis-with-doctor) with the same Stack release you plan to use for initialization. Check `starterIssues.fullstack` before adding a full-stack app. For example, an incompatible `@types/react` catalog pin blocks both browser starters even when the only existing app is a backend. The backend starter remains available. Align the catalog with the expected version in the report and run `bun install` at the root.

## Start two full-stack apps

Install [Portless](https://portless.sh) separately. Run these commands at the workspace root.

```sh
bunx @prinpo/stack init apps/shop --fullstack --portless
bunx @prinpo/stack init apps/admin --fullstack --portless
bun run --filter shop --filter admin dev
```

Open each printed address and request `/api/health` on both. Both should return `{"ok":true}`. Each Vite server proxies relative `/api` requests to its own private backend. Stop one app to verify the other remains available when running them in separate terminals. A single filtered command stops both on Ctrl+C.

| Entry points                                     | Example development script                               | Public listener           |
| ------------------------------------------------ | -------------------------------------------------------- | ------------------------- |
| Shop and admin, each with a frontend and backend | `portless shop stack dev` and `portless admin stack dev` | One Vite listener per app |
| Gallery created with `--frontend`                | `portless gallery stack dev`                             | Vite                      |
| API created with `--backend`                     | `portless api stack dev`                                 | Stack HTTP server         |
| Worker only                                      | `stack dev`                                              | None                      |

For a worker alongside HTTP, add [the worker entry](jobs.md#queue-registry-and-worker-entry) to the same app. The HTTP command stays unchanged. Portless handles app URLs. Assign distinct host ports to any databases or other Compose services each app publishes.

## Share a source package

Create `packages/messages/package.json`.

```json
{
  "name": "@demo/messages",
  "private": true,
  "type": "module",
  "exports": "./index.ts"
}
```

In `packages/messages/index.ts`, export a value.

```ts
export const message = "Hello from the workspace";
```

## Use the shared package

Add `"@demo/messages": "workspace:*"` to `dependencies` in both apps. Run `bun install` from the root. In each app replace the starter's `src/server/app.ts` with this handler.

```ts
import { message } from "@demo/messages";
import { Elysia } from "@prinpo/stack/server";

export const app = new Elysia().get("/api/health", () => ({ ok: true, message }));
```

Restart development after changing dependencies. Edit the message and refresh both health endpoints. Both servers should pick up the edit. Stack follows declared transitive workspace dependencies of server and worker imports. For live edits, export the source directly. The server watcher ignores `dist`, `coverage`, `node_modules`, `.git` and `.turbo`.

For a browser-only package, repeat the pattern with `packages/ui` and import it from both apps' route components. Vite handles hot updates. Keep server code and credentials out of UI packages. Declare React as a peer in a shared React library and keep React and React DOM in each browser app. Import shared packages by package name so Bun can resolve them after deployment.

## Check and deploy

Run from the root, using a member's installed Stack binary even with an isolated linker.

```sh
bun run --cwd apps/shop stack doctor --workspace --json
bun run --filter shop --filter admin build
bun run --cwd apps/shop build --standalone
```

Check the doctor report for distinct Portless names, the expected entries and shared packages, and an empty `issues` array. The port check is structural. Verify runtime routing at the printed URLs.

Copy `apps/shop/dist/standalone/` with relative symlinks preserved. Follow the [deployment instructions](production.md#standalone-directory) to run just that application. The two apps can use different production origins even when they share packages.
