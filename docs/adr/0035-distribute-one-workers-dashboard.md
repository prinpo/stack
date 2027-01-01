# Distribute one workers dashboard through two hosts

Keep [Stack](../../packages/stack/) as the sole framework package. The [workers dashboard](../../packages/workers-dashboard/README.md) is a separate application. Both hosts use the same UI, read model and bounded Redis inspection code. Stack owns the [worker heartbeat protocol](0034-discover-workers-by-queue-heartbeat.md) and exposes the read-only, server-side observer at `@prinpo/stack/jobs/observer`. The dashboard uses that public entry point during development and bundling.

The Stack CLI loads a trusted local job registry. It owns loopback tokens, payload access, registry validation and mutations. Generate the embedded client and shared handlers into the package staging tree on every pack. This keeps the installed CLI independent of a dashboard installation and leaves CLI assets out of standalone server deployments.

The service executable takes an explicit queue list and Redis configuration. It never loads an application or registers an action route. Serve it from a dedicated origin behind an authenticating proxy and prevent direct access. Do not consume the proxy's cookies or authorization header. Native BullMQ reads do not need a Stack dependency in the application. Missing Stack telemetry on a mixed queue cannot establish fleet size. The service omits arbitrary payloads, logs and failure strings. Retain observations only in the open tab.

Bundle the service from the same workspace and build the non-root image from its exact versioned tarball. The executable and image share a version. [Stack releases](../releases.md) remain independent. Adding built-in accounts, authorization, audit storage or persistent history would require a separate access and retention design.
