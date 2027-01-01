import type { StaticPages } from "@prinpo/stack/static";

import type site from "./site";

import { guides } from "./lib/guides";

// Stack discovers fixed routes, including /docs, from the generated route tree.
export default {
  paths: guides
    .filter(({ path }) => path !== "/docs")
    .map(({ path }) => ({
      to: "/docs/$",
      params: { _splat: path.slice("/docs/".length) },
    })),
} satisfies StaticPages<typeof site>;
