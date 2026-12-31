# Send email through interchangeable adapters

Extend [ADR 0020](0020-use-better-auth-for-the-auth-block.md) with an independent Email Block. Auth callbacks and application notifications can share one validated message contract while applications choose delivery at runtime. Keep provider-specific settings in adapters and expose native Nodemailer separately for SMTP features outside the shared contract.

Use Nodemailer for SMTP and MIME, and native fetch for the three HTTP APIs to limit runtime dependencies. Stack owns the wire mappings. A successful send means the transport accepted the message, possibly for only some SMTP recipients. Timeout or cancellation can leave acceptance unknown, so retries, deduplication and background delivery remain application decisions.
