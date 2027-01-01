---
title: Stack capability map
description: Coverage inventory of Blocks, public helpers, application patterns, development tooling, CLI commands, and production workflows.
type: index
topics: [inventory, blocks, utilities, imports, workflows]
related:
  title: References
  links:
    [
      README.md,
      application-patterns.md,
      monorepo.md,
      upgrades/README.md,
      frontend.md,
      backend.md,
      forms.md,
      eden-query.md,
      env.md,
      database.md,
      auth.md,
      email.md,
      logger.md,
      jobs.md,
      development.md,
      cli.md,
      production.md,
    ]
---

# Stack capability map

A **Block** is a composable Stack capability, usable independently wherever its underlying libraries allow. The groups below are navigation views: helpers remain documented alongside their owning capability. Use all applicable Stack facilities; enabling every Block is optional.

## Blocks

| Capability                         | Public imports                                                   | Canonical reference                                           |
| ---------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------- |
| Static pages and SEO               | `@prinpo/stack/static`                                           | [Static pages](static-pages.md)                               |
| React and TanStack Router frontend | `@prinpo/stack/react`, `@prinpo/stack/devtools`                  | [Frontend](frontend.md)                                       |
| Elysia backend                     | `@prinpo/stack/server`                                           | [Backend](backend.md)                                         |
| Eden typed API client              | `@prinpo/stack/client`                                           | [Backend](backend.md)                                         |
| Headless forms                     | `@prinpo/stack/forms`, `/forms/elysia`, Zod and TypeBox adapters | [Forms](forms.md)                                             |
| TanStack Query and Eden connector  | `@prinpo/stack/query`                                            | [Eden Query](eden-query.md)                                   |
| Varlock environment                | `@prinpo/stack/env`, `/env/server`, `/env/vite`, `/env/defaults` | [Environment](env.md)                                         |
| Drizzle database                   | `@prinpo/stack/database`, matching `/database/*` ORM subpaths    | [Database](database.md)                                       |
| Runtime assets                     | `@prinpo/stack/assets`                                           | [Production](production.md#named-commands-and-private-assets) |
| Liveness and readiness             | `@prinpo/stack/readiness`                                        | [Readiness](readiness.md)                                     |
| BullMQ background jobs             | `@prinpo/stack/jobs`, `/jobs/client`, `/jobs/elysia`             | [Background jobs](jobs.md)                                    |
| Email delivery                     | `@prinpo/stack/email`, `/email/nodemailer`                       | [Email](email.md)                                             |
| Better Auth                        | `@prinpo/stack/auth` and supported auth subpaths below           | [Authentication](auth.md)                                     |
| i18n with General Translation      | `@prinpo/stack/i18n`, `/i18n/react`, `/i18n/server`              | [Internationalization](i18n.md)                               |
| evlog logging                      | `@prinpo/stack/logger`, `/logger/elysia`, `/logger/client`       | [Logging](logger.md)                                          |

## Utilities and helpers

| Owner             | Stack facilities                                                                                                                                                                                                                                                                                                | Reference                       |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Frontend          | `createRootAndRender`; native Router APIs and devtools                                                                                                                                                                                                                                                          | [Frontend](frontend.md)         |
| Backend           | `startServer`, `StartServerOptions`, `serveApp`, `ServeAppOptions`, `startFrontend`; native Elysia/Eden and `openapi` from `@prinpo/stack/openapi`                                                                                                                                                              | [Backend](backend.md)           |
| Readiness         | `defineReadiness`, `readinessPlugin`, `liveness`, `readinessResponse`                                                                                                                                                                                                                                           | [Readiness](readiness.md)       |
| Assets            | `readPublicAsset`, `readServerAsset`                                                                                                                                                                                                                                                                            | [Production](production.md)     |
| Jobs              | `defineJob`, `defineQueue`, `defineJobContext`, `createJobsClient`, `createJobs`, `jobsPlugin`, `startJobs`, `stopJobs`, `startJobsWorker`, `withStoredResult`                                                                                                                                                  | [Background jobs](jobs.md)      |
| Forms             | `/forms/zod`, `/forms/typebox`, `validateForm`, `formIssues`, `validateTypeBox`, `typeBoxIssues`, `formBody`, `formParams`, `formQuery`, `formMessages`, `isFormError`, `isFormErrorBody`, `parseFormError`, `getFieldMessages`, `getFormMessages`                                                              | [Forms](forms.md)               |
| Query             | `createApiClient`, `ApiClient`, `CreateApiClientOptions`; returned `api`, `eden`, `queryClient`, `ApiProvider`                                                                                                                                                                                                  | [Eden Query](eden-query.md)     |
| Query connector   | `scopeEden`, `createEdenOptionsProxy`, `createEdenContext`, `createEdenTanStackQuery`, `edenQueryOptions`, `edenMutationOptions`, `edenInfiniteQueryOptions`, `getQueryKey`, `getMutationKey`; option, key, decorator, inference and utility types                                                              | [Eden Query](eden-query.md)     |
| Environment       | `ENV`, `PublicTypedEnvSchema`, `TypedEnvSchema`; `ServerEnvOptions`, `loadServerEnv`, `loadStaticEnv`, `readServerConnection`, `readJobsShutdownTimeout`, `readClientEnv`, `readLogDirectory`, `validateClientEnv`, `validateEnvCodegenPaths`; `varlockVitePlugin`, `VarlockVitePluginOptions`; defaults schema | [Environment](env.md)           |
| Database          | `defineConfig`, `DatabaseConfig`; native ORM root, dialects, drivers, migrators, relations and schema-validation subpaths                                                                                                                                                                                       | [Database](database.md)         |
| Email             | `createEmail`, `smtp`, `resend`, `postmark`, `sendGrid`, `mailbox`, `EmailClient`, `EmailMessage`, `EmailAdapter`, `EmailResult`, `EmailError`; native Nodemailer                                                                                                                                               | [Email](email.md)               |
| Auth server       | `DevAuthIdentities`, `createAuthHelpers`; bound `getSession`, `getUser`, `requireSession`, `getOrganizationBySlug`, `requireOrganization`, `getMembership`, `requireMembership`, `elysia`, `validate`                                                                                                           | [Authentication](auth.md)       |
| Auth delivery     | `authDelivery`, `sendResetPassword`, `sendVerificationEmail`, `validateAuthDelivery`; wrapped `magicLink`, `emailOTP`, `organization`, `sendInvitationEmail`                                                                                                                                                    | [Authentication](auth.md)       |
| Auth browser      | `organizationBySlug`, `useOrganizationBySlug`; native clients and plugins                                                                                                                                                                                                                                       | [Authentication](auth.md)       |
| Auth import paths | `/auth/api`, `/auth/cookies`, `/auth/social-providers`, `/auth/client`, `/auth/react`, `/auth/client/plugins`, `/auth/plugins`, `/auth/plugins/organization`, `/auth/adapters/drizzle`, `/auth/plugins/magic-link`, `/auth/plugins/email-otp`                                                                   | [Authentication](auth.md)       |
| Logging           | `logger`, `LoggerOptions`, request-context `apiError`; `isStructuredApiError`, `StructuredApiError`; native evlog configuration/error APIs                                                                                                                                                                      | [Logging](logger.md)            |
| i18n              | `createI18nClient`, `createI18nServer`, locale hooks and routing, `createLocalizedSitemap`, request-scoped translation and localized errors                                                                                                                                                                     | [Internationalization](i18n.md) |
| Browser logs      | `browserLog` from `/browser-log` or `/logger`; `/browser-log/built` build exclusion marker                                                                                                                                                                                                                      | [Logging](logger.md)            |

## Application patterns

| Pattern                                                                                                                           | Canonical reference                             |
| --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Required entries/configuration and recommended feature-oriented directory structure; generated-file ownership; independent Blocks | [Application patterns](application-patterns.md) |
| Browser/server boundary, native Router type registration, route/view separation                                                   | [Frontend](frontend.md)                         |
| Deferred application import after environment validation, modular routes/plugins/validation, type-only API contract               | [Backend](backend.md)                           |
| Shared Query cache in components/loaders, typed errors, application-owned mutation policies                                       | [Eden Query](eden-query.md)                     |
| Schema-derived request validation, one managed database, migration ownership                                                      | [Database](database.md)                         |
| Auth generation/runtime separation, sessions versus membership, URL-scoped organizations, application-owned UI/delivery           | [Authentication](auth.md)                       |
| Environment classification, profile selection, public-only client delivery                                                        | [Environment](env.md)                           |

## Development tooling

| Capability                                                                                                                                      | Canonical reference                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| The `stack()` Vite preset and `StackOptions` cover file routes, splitting, browser import protection, shared React resolution and the API proxy | [Frontend](frontend.md)                                           |
| Workspace catalogs, named URLs with Portless, shared package hot updates, separate server and worker restarts                                   | [Monorepo](monorepo.md)                                           |
| Vite+ task planning, `stackTooling()` and `stackImports()` from `@prinpo/stack/vite`                                                            | [Application patterns](application-patterns.md#new-project-setup) |
| Development `APP_ORIGIN`, scoped `devEnv.compose` and `devEnv.scripts`                                                                          | [Environment](env.md), [Development](development.md)              |
| Native router devtools                                                                                                                          | [Frontend](frontend.md)                                           |
| Environment build replacement and development/runtime HTML configuration                                                                        | [Environment](env.md)                                             |
| Private Jobs dashboard, dev and preview startup, worker identity, activity charts, job actions, payload visibility and remote Redis             | [Jobs dashboard](jobs-dashboard.md)                               |
| Local built application and worker with optional `docker-compose.preview.yml` dependencies                                                      | [CLI preview](cli.md#local-build-preview)                         |
| One development session for frontend, backend and worker, watch/restart behavior, optional `docker-compose.dev.yml`, readiness and cleanup      | [Development](development.md)                                     |
| Explicit server-to-browser logs and auth development delivery                                                                                   | [Logging](logger.md), [Authentication](auth.md)                   |

## CLI

All command workflows, machine output, flags, help, exit statuses, and diagnostic boundaries are owned by the [CLI reference](cli.md).

| Area        | Commands                                                                                                                                                                |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Application | `init` with frontend, backend, full-stack and Portless options, `dev`, `dev --workspace`, `build`, `preview`, `start`, `worker`, `worker --check` and profile selection |
| Deployment  | `build --inputs`, `build --standalone`, `build --standalone-full`, `verify --standalone`, `run`, `preflight`                                                            |
| Jobs        | `jobs status`, `jobs dashboard`                                                                                                                                         |
| Diagnostics | `upgrade --check`, `doctor`, `doctor --deep`, `doctor --workspace`, `doctor --json`, `logs`, log selectors/filters, `--json`, `--follow`, `--dir`                       |
| Environment | `env load`, `env codegen`, `env run`                                                                                                                                    |
| Database    | `db generate`, `db generate --check`, `status`, `migrate`, `push`, `pull`, `studio`, `check`, `up`, `export`                                                            |
| i18n        | `i18n`, native GT CLI commands and flags                                                                                                                                |
| Auth        | `auth generate`, `check`, `info`, `secret`, `login --as <identity> [--playwright]`                                                                                      |
| Discovery   | `--help`, leaf-command help, `--version`                                                                                                                                |

## Build and production

See [standalone directories](production.md#standalone-directory) to deploy one app outside the workspace and [the upgrade checklist](upgrades/README.md) for existing apps.

[Production](production.md) owns credential-free builds, output manifests, build assets, profile selection, runtime public configuration, startup migrations, frontend-only serving, SPA fallback/API 404 behavior, process handoff, and shutdown. Detailed environment, database, and auth contracts remain in their capability guides.

## Native API coverage and boundaries

Native exports are documented by library and import path; upstream references in the owning guides cover their full APIs. `@prinpo/stack/package.json` exposes the installed version, export map, dependency versions, and peer requirements. The database wildcard mirrors installed Drizzle ORM subpaths; optional adapters retain their native dependency requirements.

Applications own UI, business rules, mutation feedback, authorization policy, deployment infrastructure, external delivery providers, optional drivers, and production process supervision. The supported CLI baseline is Linux and Bun. SSR, application feature generation, production Docker orchestration, and hosted log aggregation are outside the provided capabilities.
