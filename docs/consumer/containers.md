---
title: Deploy Stack with Docker
description: Build a nonroot standalone image, check its size and compatibility, and coordinate migrations, HTTP and workers.
type: workflow
topics: [docker, deployment, standalone, database, jobs]
related:
  title: References
  links: [production.md, database.md, jobs.md, env.md, monorepo.md, upgrades/README.md]
---

# Deploy Stack with Docker

Build once for each target platform. Use the same immutable runtime image for HTTP and workers. A single managed HTTP process can apply committed migrations before listening. When the deployment needs a separate migration job, run it once and wait for success before starting either service.

## Build a standalone application

This Dockerfile assumes one application at the build context root, a committed Bun lockfile and a `bunfig.toml` with `env = false`. Use BuildKit. Exclude local databases, credentials, dotenv values, `.npmrc`, `.git`, `node_modules` and `dist` in `.dockerignore`. Include `.env.schema` files and supply required static values through safe build inputs. Inject deployment secrets at runtime. Browser values are public.

```dockerfile
FROM oven/bun:1.5.0 AS build
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --ignore-scripts
COPY . .
RUN --network=none bun --no-env-file ./node_modules/.bin/stack build \
    --standalone --strict-tracing --max-size 80MB

FROM oven/bun:1.5.0-slim
WORKDIR /app
COPY --from=build /app/dist/standalone/ ./
ENV NODE_ENV=production HOST=0.0.0.0
USER bun
RUN --network=none bun --no-env-file ./node_modules/.bin/stack verify --standalone
EXPOSE 3000
ENTRYPOINT ["bun", "--no-env-file", "./node_modules/.bin/stack"]
CMD ["start"]
```

For a [workspace](monorepo.md), use the repository root as the build context. Copy the workspace manifests and any lockfile inputs such as patches before installation. Copy the shared source packages before building. Run the installed CLI in the application directory. Adjust the final copy path to that member's `dist/standalone/`. Preserve hidden files and relative symlinks, including `.stack-inventory.json` and the package store. Run the CLI from the directory containing the deployed `package.json`. The final stage needs no install.

The [fullstack Dockerfile](https://github.com/prinpo/stack/blob/main/examples/fullstack/Dockerfile) also generates Stack's database forwarding modules because the example links the Stack source checkout. Published packages already contain them.

## Check runtime dependencies and compatibility

- Put `@prinpo/stack`, server imports, worker handlers, workspace packages and required database drivers in the importing package's `dependencies`. Keep Vite, TypeScript and type packages in `devDependencies` unless the running program uses them. Use Stack's public forwards for its pinned libraries. Check any direct versions with `stack doctor`.
- Declare additional commands in `standalone.entries`, private files in `standalone.assets` and extra installed runtime packages in `standalone.dependencies`. Test computed imports and native libraries inside the final image. Offline verification checks packaged files and resolvable imports without executing the app. It cannot prove live database permissions or dynamically chosen code paths.
- Use matching Bun versions, OS, CPU architecture and libc in both stages. The example uses Linux x64 and Bun 1.5.0. For native dependencies, review required install scripts, add the necessary shared libraries to the slim stage and test on the target architecture. The example disables install scripts. Verify your package set works with that choice.
- Choose a budget from your own representative build. The example limits standalone regular files to 80 decimal MB. Use `stack build --standalone --analyze` to investigate growth. Strict tracing rejects automatic fallback. For opaque loaders, qualify `--standalone-full` separately and account for its larger runtime. Neither mode installs missing packages.
- Give the runtime UID write access only to the paths the application needs. A new named volume in the example inherits the ownership of `/data`. Check the UID and permissions of existing volumes or bind mounts before rollout. Back up existing data before changing ownership. Keep SQLite on one host with compatible locking.

## Run the example in stages

From the Stack checkout root, export `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL` for the deployment. The [Compose example](https://github.com/prinpo/stack/blob/main/examples/fullstack/docker-compose.production.yml) binds HTTP and the Mailpit inbox to loopback. The example exposes dummy environment values through demo routes. Keep real secrets out of those fields.

```sh
export COMPOSE_FILE=examples/fullstack/docker-compose.production.yml
docker compose build app database
docker compose run --rm --no-deps database
docker compose up -d --wait app
docker compose run --rm --no-deps worker worker --check
docker compose up -d --wait --scale worker=2 worker
```

Stop the rollout on any failure. The optional `database` target adds the source Drizzle config, its environment accessor and committed migration directory for `stack db migrate --env production`. It shares the SQLite volume with the services. The default `runtime` target contains the standalone deployment. HTTP still performs its managed migration check at each startup. Serialize managed starts. For the ordinary single HTTP deployment, `docker compose up -d --build --wait` skips the optional migration profile and waits for HTTP health before starting workers.

With `database: "external"`, the deployment owns all schema changes. Run your own migration image or a declared command such as `stack run migrate --built` with the migration credentials, then start HTTP and workers with their own runtime credentials. Stack skips packaging managed migrations for that policy. Check [migration ownership and recovery](database.md) before adopting an existing database.

Use exec-form commands and allow enough time for SIGTERM cleanup. The example allows 35 seconds for a 30-second job drain plus cleanup. Keep producers and consumers compatible across rolling updates. Retain the previous images and a tested data recovery plan. Rolling back a container leaves applied SQL and queued jobs in place.

## Test on disposable infrastructure

From the checkout root, run `bun --no-env-file scripts/release/container.ts` with Docker Compose and BuildKit. It creates a unique project, checks both images against a 550 MB Docker image size budget, verifies nonroot execution, runs the database job before HTTP and checks a real worker result. The image measurement includes the base layers and differs from the standalone file budget and registry transfer size. The script removes its project volumes and image tags. The existing `bun --no-env-file scripts/smoke-jobs-production.ts` also exercises message persistence and Mailpit.
