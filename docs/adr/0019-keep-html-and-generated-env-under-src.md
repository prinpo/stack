# Keep HTML and generated environment modules under src

Use `src/` as Vite's root so browser source and generated accessors stay together. Require `src/index.html` and literal Varlock generation paths inside `src/env-gen/`. Reject invalid paths before resolving values or writing files.

Keep configuration, schemas, migrations, route and cache paths relative to the application root. Browser output stays in `dist/client`. [Browser imports](0032-enforce-browser-import-boundaries-in-vite.md) have additional restrictions.
