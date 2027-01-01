import type { UserConfig } from "vite";

import { existsSync } from "node:fs";
import { resolve } from "node:path";

/** Compile both entries in one graph so route components and RouterServer share context. */
export function staticRenderer(root: string, renderer: string): UserConfig {
  const pages = resolve(root, "src/prerender.ts");
  return {
    ssr: { noExternal: true, external: ["react", "react-dom"] },
    build: {
      copyPublicDir: false,
      rolldownOptions: {
        input: {
          renderer,
          site: resolve(root, "src/site.ts"),
          ...(existsSync(pages) ? { pages } : {}),
        },
        output: { entryFileNames: "[name].mjs" },
      },
    },
  };
}
