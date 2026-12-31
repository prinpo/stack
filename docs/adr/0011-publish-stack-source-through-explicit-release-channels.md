# Publish Stack source through explicit release channels

Ship TypeScript source, the Bun CLI and runtime assets. The [Node Vite export](0030-keep-workspace-applications-independent.md) supports workspace task planning.

Manually dispatch releases from `main` to npm `nightly` (prerelease) or `latest` (stable). Bun validates and packs the selected source. Node's npm CLI publishes the tested tarball with OIDC and provenance. After acceptance, create an immutable `v…` tag and GitHub Release with notes against the previous release in that channel. Tags never trigger publication.

See the [release guide](../releases.md) for selection, promotion and recovery.
