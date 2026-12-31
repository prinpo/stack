# Enforce browser import boundaries in Vite

A shared re-export can make a server module reachable from a browser entry even when the application never calls the server code. Narrowing the layout flexibility in [ADR 0002](0002-compose-independent-blocks-with-native-apis.md) and [ADR 0019](0019-keep-html-and-generated-env-under-src.md), Stack reserves `src/server/` and `*.server.*` for server runtime code and admits only the application's public client accessors from `src/env-gen/`.

The pinned TanStack Router plugin generates and splits routes but offers no import guard. Check runtime imports in Vite's client environment so aliases, linked workspace sources and split routes use the same resolution as the browser build. This preserves erased Eden types, keeps native Bun entry points independent and adds no server runtime or extra routing framework. Shared schemas and values used by the browser must live outside server modules.
