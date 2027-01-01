import { readdir } from "node:fs/promises";
import { join } from "node:path";

/** Only regular files under the build root. Never follow links or publish build metadata. */
export async function* clientFiles(directory: string, prefix = ""): AsyncGenerator<string> {
  for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
    if (entry.name.startsWith(".") && entry.name !== ".well-known") continue;
    const name = prefix + entry.name;
    if (entry.isDirectory()) yield* clientFiles(directory, name + "/");
    else if (entry.isFile()) yield name;
  }
}
