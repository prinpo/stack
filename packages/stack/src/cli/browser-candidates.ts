import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Vite's output chunks reflect aliases, plugins, route splitting and browser
// workers. Keep build-machine paths outside the browser and deployment trees.
export async function collectBrowserModules(
  enabled: boolean,
  build: (directory?: string) => Promise<number>,
) {
  const directory = enabled ? await mkdtemp(join(tmpdir(), "stack-browser-")) : undefined;
  const roots = new Set<string>();
  try {
    const status = await build(directory);
    if (!status && directory) {
      for (const file of await readdir(directory)) {
        const modules: string[] = JSON.parse(await readFile(join(directory, file), "utf8"));
        for (const id of modules) {
          for (let dir = dirname(id); !roots.has(dir); dir = dirname(dir)) {
            if (dirname(dir) === dir || dir.endsWith("/node_modules")) break;
            roots.add(dir);
          }
        }
      }
    }
    return { roots, status };
  } finally {
    if (directory) await rm(directory, { force: true, recursive: true });
  }
}
