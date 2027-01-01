import { defineConfig } from "vite-plus";

// A relative import keeps the linked preset and its helpers in Vite's config watch list.
import { stack } from "../../packages/stack/src/vite";

export default defineConfig({
  cacheDir: "../../node_modules/.vite/fullstack",
  plugins: [stack({ api: true })],
  server: { port: 5173, strictPort: true },
  lint: {
    ignorePatterns: [
      "src/routeTree.gen.ts",
      "src/env-gen/**",
      "src/server/database/auth.generated.ts",
    ],
    options: { typeAware: true, typeCheck: true },
  },
  fmt: {
    ignorePatterns: [
      "src/routeTree.gen.ts",
      "src/env-gen/**",
      "src/server/database/auth.generated.ts",
    ],
  },
});
