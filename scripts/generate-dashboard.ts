import { resolve } from "node:path";

// Bundle at development setup and release time. Backend-only consumers need
// neither the UI toolchain nor React installed to run the dashboard.
const root = resolve(import.meta.dir, "..");
const directory = resolve(root, "src/cli/jobs-dashboard");
const outdir = resolve(root, "src/generated");
await Bun.build({
  entrypoints: [resolve(directory, "main.tsx")],
  outdir,
  naming: "dashboard.js",
  target: "browser",
  minify: true,
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
});
await Bun.$`bun --bun tailwindcss -i ${directory}/dashboard.css -o ${outdir}/dashboard.css --minify`.cwd(
  root,
);
