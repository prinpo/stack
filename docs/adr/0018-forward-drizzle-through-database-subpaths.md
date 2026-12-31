# Forward Drizzle through database subpaths

Supersede ADR 0017. Export Drizzle and Stack's `defineConfig` from `@prinpo/stack/database`. Mirror ORM subpaths so drivers, dialects and validators (including `/zod`) load independently. Applications install optional peers as needed.

Generate JavaScript and declaration forwarders from the pinned wildcard exports during preparation and packaging. Preserve named and default exports. Fail on unexpected layouts, verify generated files in check mode and ship them in the tarball without committing them.
