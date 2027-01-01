---
title: Run Stack apps in a Bun workspace
description: Set up independent apps, share source, use named development URLs, and deploy one workspace member.
type: workflow
topics: [workspace, bun, portless, vite, deployment]
related:
  title: References
  links:
    [upgrades/README.md, application-patterns.md, cli.md, development.md, env.md, production.md]
---

# Run Stack apps in a Bun workspace

Use one Bun workspace for dependency management. Give each application its own Stack entries, environment schemas and development command. For existing apps, start with the [upgrade checklist](upgrades/README.md).

## Workspace root

Start with this root `package.json` or merge the relevant settings into the existing manifest. The catalog pins shared tools and UI peers. Each consumer declares its own dependencies.

```json
{
  "private": true,
  "workspaces": ["apps/*", "packages/*"],
  "catalog": {
    "react": "19.3.1",
    "react-dom": "19.3.1",
    "vite": "npm:@voidzero-dev/vite-plus-core@8.4.5000",
    "vite-plus": "1.12.0"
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
bun run --cwd apps/shop stack dev --workspace --filter shop,admin
```

Open each printed address and request `/api/health` on both. Both should return `{"ok":true}`. Each Vite server proxies relative `/api` requests to its own private backend. Ctrl+C shuts down both sessions. To stop each app separately, run its own `bun run dev` in a separate terminal.

| Entry points                                     | Example development script                               | Public listener           |
| ------------------------------------------------ | -------------------------------------------------------- | ------------------------- |
| Shop and admin, each with a frontend and backend | `portless shop stack dev` and `portless admin stack dev` | One Vite listener per app |
| Gallery created with `--frontend`                | `portless gallery stack dev`                             | Vite                      |
| API created with `--backend`                     | `portless api stack dev`                                 | Stack HTTP server         |
| Worker only                                      | `stack dev`                                              | None                      |

For a worker alongside HTTP, add [the worker entry](jobs.md#queue-registry-and-worker-entry) to the same app. The HTTP command stays unchanged. Portless handles app URLs. Assign distinct host ports to any databases or other Compose services each app publishes.

## Supervise workspace sessions

Run the installed Stack CLI from the root or any member. With an isolated linker, use `bun run --cwd apps/shop stack` as above to reach the member's binary.

```sh
stack dev --workspace
stack dev --workspace --filter shop,@demo/admin --env staging
stack dev --workspace --filter shop --filter gallery --json
```

Stack follows Bun's workspace patterns and exclusions. It selects members that declare `@prinpo/stack` and contain `src/index.html`, `src/server/index.ts` or `src/server/worker.ts`. Filters match exact package names, including scopes. Unknown names stop the command before any app starts.

Each app runs in its own directory with its own [development lifecycle](development.md), environment files, Compose policy, migrations, hooks and watchers. The optional profile applies to all selected apps. Use a separate Compose project for each managed session or configure shared services as external. A source change restarts the affected app processes while the other sessions keep running. Server environment edits can change the selected ports. Session hooks run once across watched restarts.

Stack starts the sessions directly. It recognizes the two standard dev scripts `portless shop stack dev` and `portless --name shop stack dev`. Give each app a distinct Portless name. If an outer Portless command already supplies a listener, select only one HTTP app. Use the individual package scripts for custom shell wrappers. Without Portless, Stack selects available local ports and respects Vite's `strictPort`.

### Read lifecycle events

With `--json`, stdout carries one JSON object per line. Application and tool logs go to stderr with the package name. Events from different apps can interleave. For example, a full-stack app can report the following listener addresses.

```json
{
  "app": "shop",
  "path": "apps/shop",
  "event": "ready",
  "origin": "https://shop.localhost",
  "frontend": "https://shop.localhost",
  "backend": "http://127.0.0.1:41237"
}
```

| Event                 | Meaning                                                                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `starting`            | Stack is starting the member session.                                                                                                                                    |
| `started`, `exited`   | A process starts or exits. Check `area` and `pid`, plus `code` and `signal` on exit.                                                                                     |
| `ready`               | The local HTTP listeners accept connections and the worker entry, if present, has finished startup. Use `origin` for the public address. Worker-only apps report `null`. |
| `restarting`          | The watcher detected a change at `changed`, relative to the app. Wait for the next `ready` before using its addresses again.                                             |
| `stopping`, `stopped` | The session starts cleanup, then reports its final exit `code`.                                                                                                          |

Await `startJobsWorker` at the top level of the worker entry so that readiness includes worker setup. The listener checks do not test external proxy reachability or application health endpoints. Keep certificate trust, LAN exposure and application-specific checks in your own tooling.

SIGINT and SIGTERM stop the selected sessions and wait for cleanup. The supervisor exits with 130 or 143 respectively. If a session fails, Stack stops its siblings and returns the first failure status.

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
