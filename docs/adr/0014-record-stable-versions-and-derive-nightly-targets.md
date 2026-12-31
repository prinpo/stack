# Record stable versions and derive nightly targets

Root `package.json` records the last stable version. Nightlies increment its patch and append `-nightly.YYYYMMDD.RUN_NUMBER` without committing. Stable promotion defaults to that base and accepts a plain version override for minor or major releases. Reject stale targets and nightly overrides.

After stable publication, a GitHub-hosted finalizer uses a short-lived Release App token to update only the version on current `main`. Retry concurrent pushes without force. Retry bookkeeping independently of publication. Limit the app's bypass to the required check so normal push CI still runs. Keep self-hosted preparation read-only.
