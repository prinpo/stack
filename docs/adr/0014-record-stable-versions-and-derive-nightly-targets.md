# Record stable versions and derive nightly targets

`packages/stack/package.json` records the last stable version. Block new nightlies while a newer published stable version is missing from the manifest.

Default the nightly target to the higher of the next stable patch and the highest nightly base published on npm or in a completed GitHub Release. Accept a plain `x.y.z` override at or above that target. Append `-nightly.YYYYMMDD.RUN_NUMBER` without committing. This lets a minor or major preview keep its intended version across runs without moving the channel backwards or recording a development version in Git.

Stable promotion defaults to the selected nightly's base and accepts a plain `x.y.z` override. The stable version must exceed the recorded and published stable versions.

After stable publication, a GitHub-hosted finalizer uses a short-lived Release App token to update the Stack manifest and matching `packages/stack` workspace version in `bun.lock` on current `main`. Regenerate the lockfile without installing dependencies or running lifecycle scripts. Reject unrelated changes. Retry concurrent pushes without force. Retry bookkeeping independently of publication. Limit the app's bypass to the required check so normal push CI still runs. Keep self-hosted preparation read-only.
