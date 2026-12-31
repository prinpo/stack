# Select release details from the channel

`nightly` uses the dispatched `main` commit. `latest` promotes the highest published non-draft nightly's exact commit, repacking and testing it at the [stable version](0014-record-stable-versions-and-derive-nightly-targets.md). This keeps later changes on main out of the release.

Require a fresh nightly after workflow changes so the built-in GitHub token can tag the selected commit. Rerun failed jobs within the same run to reuse validated artifacts.
