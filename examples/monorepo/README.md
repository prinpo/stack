# Four applications in one Bun workspace

From the Stack checkout, run `bun --no-env-file examples/monorepo/create.ts`. It packs the checkout into a new temporary directory, installs the workspace, generates server types and runs workspace diagnostics. Install [Portless](https://portless.sh) separately. Follow the printed `cd` command, then run `bun run dev` and open the addresses Portless prints.

| App     | Entries                                 | Try                   |
| ------- | --------------------------------------- | --------------------- |
| shop    | Frontend, backend and a periodic worker | `/` and `/api/health` |
| admin   | Frontend and backend                    | `/` and `/api/health` |
| gallery | Frontend                                | `/`                   |
| api     | Backend                                 | `/api/health`         |

Edit `packages/ui/index.ts` to update the three browser apps. Edit `packages/messages/index.ts` to change the three health responses and the shop worker's output. Each response identifies its app and public origin. The periodic worker demonstrates the process lifecycle without external services. For a queue-backed worker see the [full-stack example](../fullstack/src/server/worker.ts).

From the generated workspace root, try these commands.

```sh
bun run --cwd apps/shop stack doctor --workspace --json
bun run --filter './apps/*' build
bun run --filter './apps/*' check
bun run --cwd apps/shop build --standalone
```

Copy `apps/shop/dist/standalone` with symlinks preserved to another directory. From that directory run `PORT=8080 APP_ORIGIN=http://localhost:8080 bun run start`. The built app serves both the browser and the API. Run `bun run worker` separately to start the periodic task. Delete the temporary workspace when finished.
