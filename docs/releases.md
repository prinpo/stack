# Package releases

Stack ships TypeScript source for Bun applications. There is no compiled library distribution. CI runs root formatting, lint and type checks, example checks, the full test suite, and `bun run stack build` on pull requests, merge queues and pushes to `main`. The package integration test installs a tarball outside the workspace and verifies backend use without React, public export resolution, the defaults schema, the installed CLI and a browser build. Configure `Check` as the required branch-protection check if merge enforcement is desired.

CI and release preparation use the PC's self-hosted runner, labelled `prinpo-stack`. The npm publishing job stays on a GitHub-hosted runner because npm trusted publishing does not support self-hosted runners. See [runner operation](self-hosted-runner.md) for setup, maintenance and troubleshooting.

The manual **Release** workflow (`.github/workflows/release.yml`) accepts a **channel** and an optional plain **version** (`x.y.z`) for either channel. Run it from branch **main** and choose one of two npm channels:

| Channel   | Package version             | Git tag                      | GitHub Release                |
| --------- | --------------------------- | ---------------------------- | ----------------------------- |
| `nightly` | `0.1.1-nightly.20261101.42` | `v0.1.1-nightly.20261101.42` | Prerelease                    |
| `latest`  | `0.1.1`                     | `v0.1.1`                     | Normal release, marked latest |

The version in `packages/stack/package.json` records the **last stable release**. Stable release finalization updates it and the matching workspace version in `bun.lock` automatically. Nightlies leave it unchanged. The private example has no version field and needs no version bookkeeping.

Nightlies never run on a schedule. Every release request validates a tarball and proceeds to npm publication; there is no prepare-only mode. The UTC date comes from the workflow run's creation time; the final number is GitHub's workflow run number, preserved across job retries. Both channels share a concurrency group, and an active run is never cancelled by a newer request. GitHub may replace an older pending request when several runs queue; check the Actions page before assuming a queued release will execute. Manually pushed tags do not publish.

## Release boundaries

The Release workflow publishes only `@prinpo/stack`. It verifies the preserved archive's checksum and package identity against the prepared run, source, channel and version. The site has its own [stable documentation pin](../apps/site/README.md) and deployment origin. Refresh that pin after publication.

The [dashboard archive and image](../packages/workers-dashboard/README.md#build-and-validate-version-010-locally) have independent versions. CI validates both from one tarball. No automatic dashboard publication is configured. Before a first release, confirm the npm scope and image registry permissions. Preserve the tested tarball, its SHA-256 sum and the pushed image digest. Reserve `workers-dashboard-v<version>` tags and keep any dashboard GitHub Release off the repository's latest channel with `make_latest=false`. Roll back the service by redeploying a known image digest or reinstalling the previous tarball.

## Qualify the packed deployment

The shared package validator runs for both the nightly and the final version rebuilt from the selected nightly. It also runs locally with `bun run package:check`. The smoke test uses a nightly-shaped version. A locally packed release candidate can use the same validator without creating an npm channel or publishing anything.

The validator installs the exact tarball into a separate Bun workspace with two linked packages. It checks Vite forwarding for exact paths, wildcard routes, queries and similar paths. It builds four standalone applications, moves the directories out of the workspace, deletes the source and verifies each deployment using its own installed CLI. Runtime checks cover a served browser bundle, a second origin for signup and session lookup against migrated SQLite, and an external SQLite database provisioned by a declared operator reading a private text asset. The PostgreSQL and Redis application always builds and verifies offline. Strict tracing and size limits apply to all four builds. Web and external deployments each have a 24 MB budget. Auth and jobs each have a 55 MB budget.

After preparation, both release channels require a separate read-only deployment job on GitHub-hosted Ubuntu. It checks the preserved tarball against `SHA256SUMS`, exercises it with disposable PostgreSQL and Redis, then builds and tests the example images from the same commit. Publication waits for all checks to pass. The self-hosted runner keeps its Docker socket isolation. After a workflow change, publish a fresh nightly before promoting its commit.

Run the service-backed gate locally on a host with a local Docker daemon.

```sh
STACK_RELEASE_SERVICES=required bun --bun vp test run tests/package-release.test.ts --maxWorkers=2
bun --no-env-file scripts/release/container.ts
```

`STACK_RELEASE_SERVICES` defaults to `auto`. The live worker check runs when Docker can inspect both `postgres:17-alpine` and `redis:8.2-alpine` locally. Otherwise the validator reports the skip. Set `required` to let Docker pull missing images and fail on unavailable services. Set `off` to run only the local workspace checks. The live gate starts fresh containers on random loopback ports with temporary storage, applies the packaged PostgreSQL migration, checks the worker, then submits a Redis job over HTTP and verifies the returned PostgreSQL write. It checks the deployed CLI sees zero worker heartbeats after preflight, one after processing and zero after graceful shutdown. It never uses an existing service URL. The separate [container smoke](../packages/stack/docs/consumer/containers.md) exercises the source-linked fullstack example and its size limits.

## Document consumer upgrades

Compare the candidate with the last stable tag. Add one row in ascending target order to the [upgrade checklist](../packages/stack/docs/consumer/upgrades/README.md). Mark releases requiring no action there. Otherwise add `packages/stack/docs/consumer/upgrades/X.Y.Z.md` for the target with the usual YAML metadata, conditional actions and checks. Put pre-start warnings first. Keep installation and final verification in the checklist so readers can skip versions.

Link to the checklist from reference docs. The package already includes `docs/consumer` recursively. Keep tested code examples in the relevant reference guide. Run `bun --bun vp test run tests/release-documentation.test.ts tests/package-release.test.ts` to check the index, links and installed package.

## Publish a nightly

1. Open Actions → Release → Run workflow. Select branch **main** and channel **nightly**.
2. Leave **version** empty to use the higher of the next stable patch and the highest published nightly target. To preview a minor or major release, enter a target such as `0.2.0`. The workflow adds the `-nightly.YYYYMMDD.RUN_NUMBER` suffix.
3. Inspect the run's checks and `release-package` artifact. It contains the exact `.tgz`, `SHA256SUMS` and `release.json` (version, source commit and originating run ID).

**Check the target before publishing.** A nightly override must be at least the default target. Both npm versions and completed GitHub Releases count. For example, with stable `0.1.4`, the first nightly defaults to `0.1.5`. Once you publish `0.2.0-nightly.…`, later nightlies keep targeting `0.2.0` with **version** empty. You can repeat or raise the target, but you cannot return to `0.1.5` on this channel.

The dispatched tooling resolves the source and version. Preparation installs the selected checkout with its own Bun and Vite+ pins, runs all CI checks there and uses that checkout’s generators and validation scripts. The packer stages the member README, source, consumer guides, generated assets and root license in a temporary directory. It installs and validates the actual versioned release tarball. The consumer installs Stack from the local `.tgz`, not from the npm registry. Publication submits that preserved tarball with npm OIDC and provenance. A successful npm command is sufficient to create the Git tag and GitHub Release; the workflow does not wait for npm's public metadata or try to install the just-submitted version from npm. The GitHub Release carries the tested tarball, checksums and metadata. npm may make the version installable later, after processing.

Release notes compare against the previous published tag in the same channel. The first release in each channel gets an initial-release note and source link, avoiding GitHub's automatic selection of a tag from another channel.

## Promote to a normal release

After testing the newest successful nightly, dispatch Release on **main** and select **latest**. The workflow automatically chooses the highest published nightly version. With **version** empty, it uses the version that nightly previewed: `v0.1.1-nightly.20261101.42` becomes `0.1.1`. Drafts, unpublished releases and non-nightly tags are excluded. If no successful nightly exists, the workflow explains that a nightly must be published first. If npm is still processing the nightly, its tested tarball is available as a GitHub Release asset.

If the nightly already previews `0.2.0`, leave **version** empty to promote it to `0.2.0`. You can still override the stable version at promotion time. For example, setting **version** to `0.2.0` promotes `0.1.5-nightly.…` to `0.2.0` using the selected nightly's exact source commit.

The source commit must belong to `main` history. The final version must exceed the recorded stable version and all previously published normal versions. Both visible npm versions and completed GitHub Releases count for this policy, including successful submissions whose npm visibility is pending. The package is repacked with the final version and validated again. There is no manual tag or cross-run recovery field in the release form.

## Automatic stable bookkeeping

After npm submission and GitHub Release publication succeed for **latest**, the **Record stable version** job checks out the current `main` and commits the released version in `packages/stack/package.json` and `bun.lock` as `chore(release): record vX.Y.Z`. A short-lived Release App token authenticates the push. The job runs on a GitHub-hosted runner and installs no project dependencies. The finalizer runs `bun install --lockfile-only --ignore-scripts` and verifies that only the two Stack version lines changed. A frozen install alone can accept a stale member version. Release preparation validates the package before publication, and the App's push triggers normal `main` CI.

The finalizer re-fetches and reapplies the version change if a developer pushes to `main` concurrently. It never force-pushes, makes no duplicate commit on retry, and does not downgrade a newer stable version already recorded on `main`. A failed push leaves the published package and release intact. Rerun only the failed finalization job. A published stable version ahead of the manifest blocks new nightlies, even with an override.

After promoting `0.2.0-nightly.…` to stable `0.2.0`, the manifest records `0.2.0` and the next nightly defaults to `0.2.1`. No development-version bump is needed.

Register a private organization-owned GitHub App with repository **Contents** set to **Read and write** and webhooks disabled. Install it only on `prinpo/stack`. Add its numeric App ID and PEM private key as `RELEASE_APP_ID` and `RELEASE_APP_PRIVATE_KEY` in the repository's Actions secrets. Grant the App **Always allow** bypass on the `main` ruleset that requires `Check`. Keep branch deletion and force-push protections in a ruleset without that bypass.

## npm publishing configuration

The initial package bootstrap and OIDC validation are complete. In npm's `@prinpo/stack` settings, the trusted publisher is GitHub owner **prinpo**, repository **stack**, workflow filename **release.yml**, with no environment. Enable **direct npm publish** and **npm dist-tag** permissions, the latter for recovery. Keep account 2FA enabled. Ongoing CI needs no `NPM_TOKEN` or local bootstrap publication.

The publishing job runs on a GitHub-hosted Ubuntu runner with `id-token: write`, Node 24 and npm 11.21.0. Bun installs, tests and packs; npm publishes because Bun does not currently provide the required OIDC/provenance path. npm commands explicitly use the artifact directory as their project prefix, avoiding the checkout's Bun-only `devEngines`. Do not configure an npm token or `NODE_AUTH_TOKEN` for this job.

This workflow uses `npm publish`. npm's optional `npm stage publish` flow requires separate maintainer approval and is not enabled here. Successful submission still does not guarantee immediate public availability. See [npm staged publishing](https://docs.npmjs.com/staged-publishing/) for that separate flow.

References: [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/), [existing-package prerequisite](https://docs.npmjs.com/cli/v11/commands/npm-trust/), [Bun publishing](https://bun.sh/docs/pm/cli/publish).

## GitHub tag permissions

The GitHub-hosted publisher uses the built-in `GITHUB_TOKEN` with `contents: write` for tags and GitHub Releases. npm authentication uses OIDC, and the self-hosted preparation job keeps its read-only token. Only stable bookkeeping uses the Release App.

GitHub may require extra permission when tagging a historical commit whose workflow files differ from the default branch. For this project's normal flow, publish a fresh nightly after workflow changes rather than adding a separate credential for historical tagging. Promotion checks this before publishing and asks for a fresh nightly when needed. See GitHub's [release permissions](https://docs.github.com/en/rest/releases/releases#create-a-release).

## Recover an interrupted release

- If preparation failed, fix the problem and dispatch a new run. Nothing has been published.
- If publication failed, prefer **Re-run failed jobs** on that run. This downloads its preserved tarball; it does not pack a replacement. Avoid **Re-run all jobs**, which would try to upload a second artifact with the same name.
- There is no cross-run restore input. Use the original run's **Re-run failed jobs** for ordinary retries. If recovery requires changing workflow code, handle the historical release separately instead of dispatching a replacement with a run ID. Artifacts are retained for 90 days; download them for longer-term retention. Published releases also carry them as assets.
- If npm already contains the version, its SHA-512 integrity must match the tested tarball. Matching bytes are accepted and missing metadata steps resume. Different bytes fail: choose a new version rather than unpublishing, overwriting a package, or moving a tag.
- A new publication cannot move a channel backwards. Recovery of an identical older package may finish its GitHub metadata, but does not move the npm channel backwards or mark an older normal release latest.
- Registry visibility lag after successful npm submission does not fail the workflow. If npm succeeded but a later GitHub operation failed, let npm finish processing before retrying so its visible integrity can prove the previous submission. If GitHub asset upload failed, the release stays draft until a retry attaches all assets. Existing Git tags must already point to the intended source commit.
- If restoring a missing npm dist-tag fails, verify its permission on the trusted publisher. OIDC dist-tag management requires npm 11.21+ (the workflow pins a compatible version).
- If **Record stable version** fails after a normal release succeeds, rerun that failed job. It records the already released version without publishing again. Do not manually bump to the next patch as a workaround.

Test locally with `bun run package:check`. This prepares and validates the current source version under `dist/package`; it never publishes. Source checkout files and the lockfile remain unchanged during packaging.
