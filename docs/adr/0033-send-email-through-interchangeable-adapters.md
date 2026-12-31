# Send email through interchangeable adapters

[Auth](0020-use-better-auth-for-the-auth-block.md) and application notifications share a validated message contract. Applications choose adapters at runtime. Isolate provider settings and wire formats. Use Nodemailer for SMTP and MIME, native fetch for HTTP, and expose Nodemailer separately.

Success means transport acceptance, possibly for only some SMTP recipients. Timeouts and cancellation leave acceptance uncertain, so applications own retries, deduplication and background delivery.
