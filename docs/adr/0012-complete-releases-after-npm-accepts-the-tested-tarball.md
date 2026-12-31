# Complete releases after npm accepts the tested tarball

Install and test the exact tarball in isolation before publishing. Successful npm submission gates GitHub publication because registry indexing can lag. Check both npm and completed GitHub Releases to prevent regressions.

Retain the tarball, metadata and checksums for recovery. A failed submission fails the job. Skip resubmission only when the published integrity matches. Never replace a version or move a tag.
