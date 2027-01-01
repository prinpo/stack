import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { documentedExample } from "./documentation";

/** Run the same documented app against source links and the installed tarball. */
export async function staticExample(directory: string, packageRoot: string) {
  await mkdir(join(directory, "src/routes"), { recursive: true });
  for (const [path, heading, language] of [
    ["stack.config.ts", "Enable generation", "ts"],
    ["src/index.html", "Browser shell", "html"],
    ["src/site.ts", "Router factory", "ts"],
    ["src/main.tsx", "Mount the site", "tsx"],
    ["src/routes/__root.tsx", "Root route", "tsx"],
    ["src/routes/index.tsx", "Home page", "tsx"],
    ["src/routes/docs.$.tsx", "Parameterized route", "tsx"],
    ["src/prerender.ts", "Page inventory", "ts"],
  ])
    await writeFile(
      join(directory, path),
      await documentedExample(packageRoot, "static-pages.md", heading, language),
    );
}
