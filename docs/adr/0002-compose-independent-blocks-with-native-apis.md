# Compose independent blocks with native APIs

Expose native names and inferred types through independent `@prinpo/stack/...` entry points. Add helpers where they remove repeated setup. Importing one Block must not initialize another or pull server code into the browser.

Applications choose their layout within the [entry conventions](0019-keep-html-and-generated-env-under-src.md) and [browser boundaries](0032-enforce-browser-import-boundaries-in-vite.md). Standard `startServer` composes [environment validation](0009-resolve-deployment-configuration-at-runtime.md) and [managed migrations](0016-manage-one-database-with-mandatory-production-migrations.md) before loading app code. Lower-level APIs remain independent.
