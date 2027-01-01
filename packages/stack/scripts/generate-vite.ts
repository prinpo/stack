import { resolve } from "node:path";

/** Node's package loader cannot strip TypeScript inside node_modules. */
export async function generateVite(root: string) {
  await Bun.build({
    entrypoints: [resolve(root, "src/vite.ts")],
    outdir: resolve(root, "src/generated"),
    target: "node",
    format: "esm",
    packages: "external",
    // Bun otherwise includes the random staging directory in source-path comments.
    minify: { whitespace: true },
  });
}
if (import.meta.main) await generateVite(resolve(import.meta.dir, ".."));
