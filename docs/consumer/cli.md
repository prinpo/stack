---
title: Stack CLI for agents
description: Select Stack commands to inspect application structure, retrieve logs, validate configuration, generate schemas and migrations, and run application lifecycles.
type: workflow
topics: [cli, diagnostics, logs, migrations, authentication, environment, preview, workers]
related:
  title: Related
  links: [development.md, production.md, jobs.md, env.md, logger.md, database.md, auth.md]
---

# Stack CLI for agents

Run commands from the consuming application's root. Stack's CLI supports Linux and Bun. Use the installed executable from a package script, or `bunx --no-install stack <command>`; the commands below use that explicit form. Missing tooling is an installation problem: Application lifecycle commands never download tools implicitly; `init` explicitly installs the new project’s dependencies. Vite+ is application-owned development tooling.

Keep this application `bunfig.toml` setting so Varlock owns dotenv precedence even when Bun runs package scripts:

```toml
env = false
```

For direct execution, `bun --no-env-file` also disables Bun dotenv loading.

## Initialize a project

For multiple apps follow [the workspace walkthrough](monorepo.md). Existing apps can [upgrade](upgrades/README.md) in place.

From the parent directory, run `bunx @prinpo/stack init`. It asks for a lowercase unscoped npm package name or a workspace path, then optional Zed/VS Code settings. Both or neither editor can be selected. All prompts finish before files are created.

```sh
bunx @prinpo/stack init my-app --no-editor
bunx @prinpo/stack@nightly init my-app --editor zed --editor vscode
bunx @prinpo/stack init apps/shop --fullstack --portless
bunx @prinpo/stack init apps/api --backend --portless
```

A supplied name skips the name prompt. In a workspace, editor settings are opt-in. Editor flags skip the editor prompt; without a terminal, omitted editor flags mean no editor files. Without a terminal or a name, initialization fails with usage instructions. Unknown editors, conflicting flags, absolute paths, traversal, and existing destinations are rejected before writing. `--editor` can be repeated; `--no-editor` cannot be combined with it.

Initialization installs the exact Stack release running the command and that release's pinned local tooling, plus compatible React peers for browser apps. The default `--frontend` creates a TanStack Router frontend. Choose `--fullstack` to add a same-origin API or `--backend` for an API without React. Both API variants include `GET /api/health`. Each project gets editable configuration and a README. Standalone projects get a Git repository on `main` with hooks. It then formats and checks files and runs Vitest. Run `bun run dev` in the new directory. Edit `src/routes/index.tsx` for the home page or `src/server/app.ts` for the API.

In a Bun monorepo, declare the destination in the root `package.json` workspaces first. For example, with `"workspaces": ["apps/*"]`, run `init apps/shop` from the root or `init shop` from `apps/`. Stack uses `shop` as the package name, creates missing parent directories, runs `bun install` at the workspace root, and checks the new app in its own directory. The workspace owns Git, hooks, the lockfile, linker, and dependency overrides. Stack leaves the root manifest alone. Paths with multiple components must match the workspace configuration.

The initializer reuses compatible default Bun catalog entries with `catalog:`. Run the Stack release pinned in the catalog. Incompatible catalogs, overrides, old Bun pins and duplicate package names fail before creation. The generated TypeScript config extends the root `tsconfig.base.json` or `tsconfig.json` when available. Root Vite+ policy and `AGENTS.md` stay at the root when present. Declare app dependencies directly even when using a hoisted linker.

The optional `--portless` flag writes `"dev": "portless --name shop stack dev"` for a project named `shop`. The explicit `--name` also works for names that double as Portless commands, such as `service`. Choose a single DNS label and install [Portless separately](development.md#named-urls-with-portless). Without the flag, the script remains `stack dev`.

On failure or interruption after creation, inspect the retained project and follow the recovery command. Cancelling a prompt creates nothing.

Bun is required. Standalone initialization also requires Git. Linux is tested; the CLI does not reject other platforms, but unsupported operations may fail. Editor files do not install extensions: install Oxc for Zed or VS Code's recommended Vite Plus Extension Pack. Use local commands from the project root, such as `bun run check` and `bun run test`.

## Choose a command by evidence needed

| Task                                       | Command                                                       | What the result establishes                                                                                 |
| ------------------------------------------ | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Inspect a new or unfamiliar application    | `bunx --no-install stack doctor --json`                       | Detected entry points, schema directories, Compose, database migrations, auth files, and configured locales |
| Audit an upgrade                           | `bunx --no-install stack upgrade --check --json`              | Blocking findings and changes to review for the installed version                                           |
| Check generated artifacts                  | `bunx --no-install stack doctor --deep --json`                | Generated Auth freshness and managed SQL drift, without a live database                                     |
| Detect ungenerated SQL                     | `bunx --no-install stack db generate --check --json`          | Current schema compared with local snapshots                                                                |
| Inspect proposed migration operations      | `bunx --no-install stack db generate --explain --output json` | Native Kit operations against local snapshots, including affected schema objects                            |
| Inspect complete schema SQL                | `bunx --no-install stack db export --output json`             | [Full declarations and warnings for upgrade review](database.md#compare-sql-across-upgrades)                |
| Check applied migrations                   | `bunx --no-install stack db status --json`                    | Read-only migration history on the selected database                                                        |
| Check a deployment offline                 | `bunx --no-install stack verify --standalone --json`          | Packaged file inventory, links, entry points and statically resolved dependencies                           |
| Run a deployment command                   | `bunx --no-install stack run audit --built -- --dry-run`      | Runs the declared `audit` entry and forwards its arguments                                                  |
| Run application probes                     | `bunx --no-install stack preflight --entry readiness --json`  | Bounded [readiness checks](readiness.md) declared by the application                                        |
| Sample production queues                   | `bunx --no-install stack jobs status --entry queues --json`   | [Queue activity and worker visibility](jobs-dashboard.md) at the instant of the sample                      |
| Verify a built worker before deployment    | `bunx --no-install stack worker --check`                      | Server configuration, datastore and handler initialization succeed in a fresh worker process                |
| Monitor queues and worker heartbeats       | `bunx --no-install stack jobs dashboard`                      | [Jobs dashboard](jobs-dashboard.md) with live status, retained data and optional remote access              |
| Inspect recent request failures            | `bunx --no-install stack logs errors --json`                  | Persisted local error events                                                                                |
| Trace one request                          | `bunx --no-install stack logs <request-id> --json`            | Persisted events selected by the native request selector                                                    |
| Watch a reproduction                       | `bunx --no-install stack logs --follow --json`                | New local events as newline-delimited JSON                                                                  |
| Inspect configuration                      | `bunx --no-install stack env load --agent`                    | The native effective server configuration report                                                            |
| Open a protected screen in development     | `bunx --no-install stack auth login --as admin`               | Single-use URL for a declared test identity                                                                 |
| Check auth generation drift                | `bunx --no-install stack auth check`                          | Generated auth schema matches current configuration                                                         |
| Inspect auth configuration                 | `bunx --no-install stack auth info`                           | JSON config/schema paths, adapter, and enabled plugin IDs                                                   |
| Inspect translation inputs                 | `bun stack i18n translate --dry-run`                          | Catalogs selected by the pinned GT CLI                                                                      |
| Generate SQL after schema changes          | `bunx --no-install stack db generate --name <change>`         | New native Drizzle migration artifacts                                                                      |
| Check migration history                    | `bunx --no-install stack db check`                            | Native Drizzle migration consistency checks                                                                 |
| Apply migrations to a development database | `bunx --no-install stack db migrate`                          | Native migrator completed against the selected database                                                     |

Use the actual command exit status when deciding whether a step succeeded. Stack preserves native tool output and failure statuses; its own diagnostics go to stderr. Use leaf-command `--help` to discover native flags rather than guessing them.

## Structural diagnosis with doctor

```sh
bunx --no-install stack doctor --json
bunx --no-install stack doctor --workspace
bunx --no-install stack doctor --workspace --json
bunx --no-install stack doctor --auth-config src/server/auth/options.ts --auth-schema src/server/database/auth.generated.ts --json
```

Doctor imports and validates the optional `stack.config.ts` and inspects the other conventional files structurally. It resolves no credentials, starts no services, and runs no lifecycle scripts. Its JSON includes `config` with the Stack configuration source, registered scripts and `jobsDashboard` when configured. Human-readable output shows effective actions and payload visibility for each enabled command. Inspect `enabled`, `ready`, and `reason` where present in `frontend`, `backend`, `worker`, `database`, `auth`, `i18n`, `compose`, and `previewCompose`. `env.client` and `env.server` report directory presence. Compose and database findings distinguish configuration overrides from missing files.

In an application, `dependencyIssues` reports incompatible declarations and overrides for Stack-owned libraries, including Better Auth. Doctor reads declared versions and catalog entries. Use the lockfile to check what was actually installed. The database report includes `ownership` and `dev`. Auth's `schemaPresent` records file presence and `freshness` starts as `not_checked` for an existing file.

Use `stack doctor --deep --json` in a trusted application directory to run the Auth generator comparison and, for managed databases, the SQL snapshot check. This loads application configuration and static schema modules. Keep those modules free of side effects. External databases retain their own migration workflow. Use [database diagnostics](database.md) for connected checks.

Before upgrading, run `stack upgrade --check --json` against the installed target release. It combines deep checks with the Bun and frontend toolchain, import and environment conventions, and deployment settings. Resolve blocking `issues` and read the `review` list, including any development login, translation and migration steps. It does not install packages or apply changes.

From a workspace root or member, `stack doctor --workspace` checks Stack apps in separate processes. With an isolated linker, run the command from a member that installs Stack. The report shows each app's path, capabilities and Portless name or inferred development ports. Shared packages list the apps that depend on them, including through other packages. Other workspace members count toward the summary but do not get an app check.

A `✓` marks a passing check, `○` an absent item and `!` a finding. Repeated version conflicts appear once with the affected members and starters. A blocked `stack init` variant can fail the workspace check even when every existing app passes. Run `stack doctor` in an app's directory for its full structural report.

The JSON report separates two dependency checks.

- `applications[].dependencyIssues` checks each app's declared Stack, Vite+, Vite, TypeScript, Router, React, React DOM and type packages against the release's tested versions. Stack resolves default catalog references and applies root overrides. It skips version comparisons for local `file:` and `workspace:` links.
- `starterIssues.frontend`, `starterIssues.backend` and `starterIssues.fullstack` list the Bun, default catalog and override conflicts that would block each `stack init` variant. These checks run even in an empty workspace. They cover dependency policy only. The destination, package name and install are checked during initialization.

The top-level `issues` array includes both checks. A conflict affecting several starters appears once with the affected flags. Any issue produces a nonzero exit, even if it affects only future starters. The report also includes shared `packages` and checks duplicate package and Portless names, conflicting fixed Vite ports, missing workspace dependencies and Bun dotenv settings. Port checks look for literal `server.strictPort: true` in `vite.config.ts`. Apps can share a preferred port when automatic fallback is enabled. Computed ports and external proxy configuration require runtime verification.

Respond to findings at their actual boundary:

- If doctor finds no application, add the entry for the intended capability. Use `src/index.html` for a frontend, `src/server/index.ts` for HTTP, or `src/server/worker.ts` for a worker.
- Legacy root `index.html`: move it into `src/` and update its module URL and public assets; see [application patterns](application-patterns.md).
- Enabled database has no migrations: inspect the schema/config, generate and review a migration, then rerun doctor. Development can run before migrations exist; production build/start require them.
- Auth files missing: inspect the configured paths and use `auth info`, `auth generate`, and `auth check`; see [authentication](auth.md).
- i18n reports configured locales from root `gt.config.json`. Fix malformed configuration before rerunning doctor. See the [i18n Block](i18n.md).
- Optional capability absent: treat it as informational unless the requested feature needs that capability.

Doctor returns nonzero for invalid Stack configuration, a missing registered script, an absent application, an obsolete frontend entry, or an enabled database, auth, or i18n capability that lacks a required file. Use the narrower commands below and runtime logs to verify database and authentication behavior.

## Configure lifecycle ownership

Use an optional `stack.config.ts` at the application root. Each omitted option uses Stack's existing conventions. Export data only so doctor and the CLI can import the file without starting services or resolving credentials. Keep deployment values in [Varlock](env.md).

```ts
import { defineConfig } from "@prinpo/stack/config";

export default defineConfig({
  compose: { dev: "start-only", preview: "external" },
  database: "external",
  jobsDashboard: { dev: true, preview: true },
  scripts: {
    dev: { pre: "prepare:dev" },
    preview: { post: "cleanup:preview" },
  },
});
```

Use `jobsDashboard` to [start the Jobs dashboard](jobs-dashboard.md#start-with-dev-or-preview) alongside each local command. Omit a command or set it to `false` to leave the dashboard off. With `dev: true`, **job actions and sensitive payloads are enabled**. With `preview: true`, both are disabled. An object enables the dashboard and overrides individual defaults. For example, `dev: { actions: false, payloads: false }` starts a read-only dashboard with payloads hidden. Stack skips automatic startup for the `prod` and `production` profiles and omits this setting from the build manifest.

For a managed database, `stack dev` applies existing migrations on the `development` profile before the pre script. Use `database: { dev: "manual" }` to keep development migrations explicit. See [the upgrade checklist](upgrades/README.md) for existing hooks.

Compose defaults to `managed` for both `dev` and `preview`. Use `start-only` to leave the project running or `external` to manage it independently. `database: "external"` leaves migrations under explicit ownership even if a root `drizzle.config.ts` exists. See [Compose dependencies](development.md#development-compose-dependencies) and [the database lifecycle](database.md#migration-ownership-and-diagnostic-boundaries).

For `start.pre` and `worker.pre`, a [declared standalone entry](production.md#named-commands-and-private-assets) runs directly and takes precedence over a package script with the same name. Otherwise each script name refers to one entry in the app's `package.json`. Stack executes that entry with `/bin/sh` and makes local package binaries available. Register each phase explicitly. Scripts inherit the command's environment, including `APP_ENV` and `NODE_ENV`. For development, [select individual variables](development.md#development-compose-dependencies) with `devEnv.compose` and `devEnv.scripts`. Other phases can use `stack env run` inside the specific script that needs Varlock.

| Command           | `pre`                                                                | `post`                                                  |
| ----------------- | -------------------------------------------------------------------- | ------------------------------------------------------- |
| `dev`, `preview`  | After Compose startup and before app launch                          | After app shutdown and before managed Compose stops     |
| `build`           | Before building                                                      | After outputs are ready and before manifest publication |
| `start`, `worker` | Before process handoff, using the script name captured at build time | Deployment supervisor owns actions after process exit   |

Dev and preview run their scripts once per session, including cleanup on an orderly interrupt or a failed `pre`. A failed Compose startup skips both scripts. A failed `post` still allows Compose cleanup and preserves any earlier failure status. Build runs `post` after a successful build and publishes its manifest only when `post` succeeds. `worker --check` runs the readiness check alone. Preview uses its own scripts when launching built processes.

## Start and stop local dependencies

Run these commands from the application root to control Compose on its own.

```sh
bunx --no-install stack docker up
bunx --no-install stack docker down
bunx --no-install stack docker up --profile preview
bunx --no-install stack docker down --profile preview
```

The default `development` profile uses `docker-compose.dev.yml`. The `preview` profile uses `docker-compose.preview.yml` with Stack's usual `-preview` project suffix. `up` waits for Compose readiness and leaves services running. `down` stops the project and preserves its containers and volumes. Both work with `external` session policies and refuse to operate while another Stack command or session holds the project's lock.

Here `--profile` selects the local Stack project. Use Docker Compose's environment settings, such as `COMPOSE_PROFILES` for native service profiles or `COMPOSE_ENV_FILES` for additional env files. See [Docker Compose environment variables](https://docs.docker.com/compose/how-tos/environment-variables/envvars/).

## Retrieve logs before changing code

```sh
bunx --no-install stack logs --json
bunx --no-install stack logs errors --json
bunx --no-install stack logs <request-id> --json
bunx --no-install stack logs --follow --json
bunx --no-install stack logs --env staging --json
bunx --no-install stack logs --dir ./saved-logs --json
bunx --no-install stack logs --help
```

One-shot `--json` returns the native result object; `--follow --json` emits one JSON event per line. Capture a bounded one-shot report first, correlate request IDs and fields, then follow while reproducing when necessary. Stop following after obtaining the evidence needed.

Directory precedence is explicit `--dir`, then selected-profile `LOG_DIR`, then `.evlog/logs`. `--dir` skips environment loading; otherwise Stack resolves only `LOG_DIR` and its dependencies, so unrelated missing application credentials need not block diagnosis. Native evlog selectors and filters pass through. Usage telemetry is disabled.

Empty results do not prove the request succeeded: verify the selected directory/profile, that the request occurred, and [logger persistence and filtering](logger.md). Production uses native JSON stdout; this command reads local files and supplies no hosted log aggregation.

## Configuration inspection and generation

```sh
bunx --no-install stack env load --agent
bunx --no-install stack env load --client --agent
bunx --no-install stack env load --env staging --format json
bunx --no-install stack env codegen
bunx --no-install stack env codegen --client
bunx --no-install stack env codegen --server
bunx --no-install stack env run --env staging -- bun scripts/job.ts
```

`load` and `run` default to the effective server graph, including Stack-owned connection settings. `--client` selects the independent public client graph. `--client` and `--server` are mutually exclusive. Codegen without a selector processes both existing conventional schema directories; absent optional directories are skipped, but an explicitly selected missing directory fails. Existing invalid schemas and missing generation annotations fail normally.

Use native Varlock options and output for these operations. Help before `env run --` describes the environment operation; arguments after `--`, including help flags, belong to the executed program. Server codegen includes Stack's owned declarations. Local TypeScript accessors use `@prinpo/stack/env`, including when these commands generate them automatically. Generated destinations must be literal paths inside `src/env-gen/`. See [environment](env.md) for exposure, profiles, and resolver behavior. Configuration reports may contain application data: keep credentials out of checked-in diagnosis artifacts.

## Database changes

By default, root `drizzle.config.ts` enables Stack's one managed database. `database: "external"` leaves schema operations to explicit commands. Use native schema definitions through Stack's [database import paths](database.md).

```sh
bunx --no-install stack db generate --name add_notes
bunx --no-install stack db check
bunx --no-install stack db migrate
bunx --no-install stack doctor --json
```

After changing schema, generate SQL, inspect the resulting files under root `migrations/`, and check the migration history. Restart `stack dev` to apply reviewed migrations on the development profile, or run `stack db migrate` during an existing session. Commit complete native migration folders, including snapshots. With the managed policy, production startup applies those migrations before importing the app or listening.

| Command       | Use and configuration boundary                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `db generate` | Generate migration artifacts from schema; static configuration only                                                            |
| `db check`    | Check native migration consistency; static configuration only                                                                  |
| `db up`       | Upgrade migration snapshots using the native operation; static configuration only                                              |
| `db export`   | Export schema SQL using the native operation; static configuration only                                                        |
| `db migrate`  | Apply migrations; resolves runtime server configuration and connects                                                           |
| `db push`     | Push schema directly; resolves runtime configuration and changes the target database without producing reviewed SQL migrations |
| `db pull`     | Introspect the target; resolves runtime configuration and connects                                                             |
| `db studio`   | Open native Studio; resolves runtime configuration and connects                                                                |

Each command accepts Stack's `--env <profile>` plus native Drizzle flags. `--out` is rejected because Stack owns `./migrations`. Leaf help works without config or credentials, for example `bunx --no-install stack db generate --help`. Keep normal application development on reviewed migrations; select direct `push` intentionally for a disposable or otherwise appropriate target.

Migration-generation success does not prove migrations were applied. Doctor reports local artifacts only, and auth check reports generated schema only. Diagnose a runtime migration failure from its native output and the selected database settings; see [production startup](production.md).

## Authentication configuration

```sh
bunx --no-install stack auth info
bunx --no-install stack auth generate
bunx --no-install stack auth check
bunx --no-install stack auth secret
```

`info`, `generate`, and `check` support `--config`, `--output`, and `--env`. They load static settings and execute the chosen configuration in a separate Bun process without connecting to a database. Keep that module free of live database initialization, using the [auth configuration/runtime separation](auth.md).

`generate` creates native Drizzle auth schema; replacing an existing output requires explicit `--yes`. When auth options change, inspect the change, regenerate with `auth generate --yes`, then run `db generate` and review the SQL migration. `check` returns nonzero for missing or stale generated schema; it does not verify applied database migrations. `info` prints JSON with config/schema paths, adapter, and plugin IDs. `secret` produces a random secret without loading application configuration; store it using the application's server-secret mechanism.

### Development login

```sh
bunx --no-install stack auth login --as admin
bunx --no-install stack auth login --as member --playwright
```

Declare identities in [`auth.dev.ts`](auth.md#development-login-for-agents-and-e2e-tests) and start `stack dev` in the same application directory. The first command prints a one-time URL valid for 60 seconds. The second prints Playwright storage state JSON. Keep both outputs private. The running backend selects the profile and database.

## Lifecycle and profiles

```sh
bunx --no-install stack dev
bunx --no-install stack build
bunx --no-install stack build --standalone
bunx --no-install stack preview
bunx --no-install stack preview --env preview
bunx --no-install stack start
bunx --no-install stack start --env staging
bunx --no-install stack worker --check --env staging
bunx --no-install stack worker --env staging
bunx --no-install stack --help
bunx --no-install stack --version
```

| Command         | Purpose                                        | `NODE_ENV`  | Default Varlock profile |
| --------------- | ---------------------------------------------- | ----------- | ----------------------- |
| `stack dev`     | Develop from source with watching              | development | development             |
| `stack build`   | Build deployable artifacts                     | production  | production              |
| `stack preview` | Run the last build and local services together | production  | development             |
| `stack start`   | Run the HTTP process in production             | production  | production              |
| `stack worker`  | Run a jobs worker in production                | production  | production              |

For these commands, `--env` takes precedence over inherited `APP_ENV`, then the default in the table applies. The profile selects runtime files for both the app and worker. Browser values compiled into the build keep their build-time values.

Use `stack build --standalone` to include a [relocatable Bun deployment](production.md#standalone-directory) in `dist/standalone/`. Use `stack build --standalone-full` for custom loaders that need all Stack runtime dependencies. The summary reports deployment bytes separately from browser assets. Ordinary builds also clear a previous standalone directory.

### Build reports and verification

```sh
bunx --no-install stack build --inputs --json
bunx --no-install stack build --standalone --analyze --strict-tracing --json
bunx --no-install stack verify --standalone --json
```

- `--inputs` lists paths relative to the application or workspace root. It groups application, workspace, configuration, runtime, asset and verification inputs. It leaves existing builds in place. Check dynamic filesystem reads and test tools before using this inventory to write a Docker allowlist.
- `--json` reserves stdout for the report. Build tools and hooks write progress to stderr. Successful reports include the profile, elapsed milliseconds, output directories, file counts and bytes. For deployments, `standalone` adds package count, tracing, copying and verification times, plus `fallbacks`. Failed builds exit nonzero. Read stderr for the cause.
- `--analyze` adds per-package bytes, owners, inclusion paths, shared dependencies, duplicate versions, source maps and declarations. Treat [browser-only candidates](production.md#standalone-directory) as suggestions based on emitted Vite modules and the runtime graph. Check server rendering, workers, operator commands and dynamic loading before moving packages to development dependencies.
- `--strict-tracing` fails if a build would automatically retain all of Stack's runtime dependencies. Use it with `--standalone`. Omit it when explicitly requesting `--standalone-full`.
- `--max-size 150MB` limits the whole standalone directory. `--max-browser-size 5MiB` limits the browser directory including generated compressed variants. Use bytes or decimal or binary units. Regular files count once and symbolic links add no bytes. An exceeded budget prevents publication of the build manifest.
- Standalone builds run offline verification automatically. Repeat `stack verify --standalone` from source or the relocated directory. It checks the recorded files, links and runtime imports without executing the application. Opaque shell commands, custom loaders, dynamic paths, provider settings and live service behavior still need runtime checks.

For an active check, use a trusted deployment and disposable services. The following example assumes a declared `audit` command, a route that returns success at `/ready`, and a JSON object of string overrides in a private file outside the build.

```sh
bunx --no-install stack verify --standalone --smoke --smoke-env /tmp/test-settings.json --path /ready --command audit -- --dry-run
```

This copies the deployment into a temporary directory, uses a loopback port and the test profile with production behavior, checks HTTP and a public asset when available, stops HTTP, checks the worker when present, then runs the optional command. Select a specific file with `--asset /logo.svg`. To test SPA navigation, set `--path` to an application route such as `/reports/current`. The request accepts HTML. The app and its startup hooks can make external changes. Managed startup requires `--allow-migrations` because it can apply SQL. Keep real credentials out of the smoke environment. See [production deployment](production.md) and [container examples](containers.md).

### Local build preview

After `stack build`, run `stack preview` from the application root. Stack reads the successful build manifest, starts dependencies from `docker-compose.preview.yml` if present, and waits for Compose readiness. Bun runs the built app locally. When both HTTP and a worker are present, preview waits for the HTTP entry to finish startup, including Stack’s database migrations, before launching the worker as a separate process. Frontend-only, backend-only and worker-only builds use the same command. In a worker-only build with the Database Block, preview applies the packaged migrations before importing the worker.

Preview runs without a source watcher. Rebuild after source edits and restart preview after runtime configuration changes. Ctrl+C stops HTTP and the optional dashboard, drains the worker, and stops the preview Compose project. An application process failure ends the session. A dashboard failure leaves the app running.

Read [development](development.md) for process/watch/Compose behavior and [production](production.md) for build artifacts, startup, migrations, and shutdown.

Use `stack dev --workspace --filter shop,admin --json` for [workspace lifecycle events](monorepo.md#supervise-workspace-sessions) from selected applications.

## Jobs workers

`stack dev` detects `src/server/worker.ts` and runs it as a dedicated process alongside any frontend and backend entries. It starts Compose first, labels each process's output, drains the backend and worker on server source or shared dependency edits, and stops Compose after the application processes exit. A worker-only project uses the same command.

`stack doctor --json` reports the worker entry. `stack build` packages it. Run `stack worker [--env profile]` to consume jobs from the successful build, or `stack worker --check` to verify readiness and cleanup without consumption. Deploy worker replicas independently of HTTP.

## Jobs dashboard

Run `bunx --no-install stack jobs dashboard` from the source app for a private session independent of `jobsDashboard`. Open the full terminal link. The listener binds to loopback and skips busy ports. The standalone command defaults to read-only access with payloads hidden.

| Option              | Effect                                                                                                                                                                                          |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--registry <path>` | Import a named `jobs` export instead of discovering `src/server/jobs.ts` or `src/server/jobs/index.ts`.                                                                                         |
| `--port <number>`   | Start at this port (default 7085) and try consecutive ports. Use 0 for OS assignment.                                                                                                           |
| `--actions`         | Allow [individual job changes](jobs-dashboard.md#manage-one-job) such as pause, resume, retry and reschedule.                                                                                   |
| `--payloads`        | Show sensitive inputs, results, errors and logs. Combine with `--actions` to edit or clone inputs.                                                                                              |
| `--env <profile>`   | Override `APP_ENV` and the default `development` profile.                                                                                                                                       |
| `--remote`          | Use production runtime settings and allow a non-development profile, non-local Redis or `STACK_JOBS_DASHBOARD_REDIS_URL`. See [remote setup](jobs-dashboard.md#connect-to-a-remote-deployment). |
