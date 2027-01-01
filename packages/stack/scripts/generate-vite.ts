import { resolve } from "node:path";

/** Node's package loader cannot strip TypeScript inside node_modules. */
export async function generateVite(root: string) {
  await Bun.build({
    entrypoints: [resolve(root, "src/vite.ts")],
    outdir: resolve(root, "src/generated"),
    target: "node",
    format: "esm",
    packages: "external",
  });
}
if (import.meta.main) await generateVite(resolve(import.meta.dir, ".."));
