# Use General Translation for i18n

Use General Translation's React and Bun-compatible adapters with application-owned local JSON catalogs. Root `gt.config.json` declares locales and routing for offline inspection. Browser and server work independently with dictionaries under `src/i18n/{client,server}/{locale}.json`.

Infer keys from each source dictionary. GT needs the default catalog for lookup, so the browser ships it even for other locales. Missing translations fall back to source text. Missing source IDs are errors.
