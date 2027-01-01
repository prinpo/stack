import type { Plugin } from "vite";

import { randomUUID } from "node:crypto";
import { realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/** Report physical modules Vite actually shipped, including worker builds. */
export function browserModules(): Plugin | undefined {
  const directory = process.env._STACK_BROWSER_GRAPH;
  if (!directory) return;
  return {
    name: "prinpo:browser-modules",
    apply: "build",
    generateBundle(_, bundle) {
      const modules = new Set<string>();
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        for (const id of chunk.moduleIds) {
          const path = id.split(/[?#]/, 1)[0];
          if (!isAbsolute(path)) continue;
          try {
            modules.add(realpathSync.native(path));
          } catch {
            // Virtual modules have no package identity.
          }
        }
      }
      writeFileSync(join(directory, randomUUID() + ".json"), JSON.stringify([...modules]), {
        flag: "wx",
      });
    },
  };
}
