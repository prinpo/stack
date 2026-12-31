# Enforce browser import boundaries in Vite

Guard runtime imports in Vite's client environment so aliases, reexports, linked packages and split routes cannot leak server code. The Router plugin splits routes but does not check imports.

Reserve `src/server/` and `*.server.*` for server runtime code. Allow only public client accessors from `src/env-gen/`. Keep shared browser values outside server modules. Erased type imports remain valid and Bun entry points stay independent.
