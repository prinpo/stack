# Select release details from the channel

`nightly` uses the dispatched `main` commit. `latest` promotes the highest published non-draft nightly's exact commit, repacking and testing it at the [stable version](0014-record-stable-versions-and-derive-nightly-targets.md). This keeps later changes on main out of the release.

Resolve the release with the dispatched tooling. Read the Stack manifest at the selected commit and run installation, generators, packaging and consumer validation with that checkout’s own pinned tools. Stage generated files and the release version outside the checkout.

Require a fresh nightly after workflow changes so the built-in GitHub token can tag the selected commit. Rerun failed jobs within the same run to reuse validated artifacts.
