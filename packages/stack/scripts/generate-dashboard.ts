import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Bundle at development setup and release time. Backend-only consumers need
// neither the UI toolchain nor React installed to run the dashboard.
const root = fileURLToPath(new URL("../", import.meta.url));
const directory = resolve(root, "src/cli/jobs-dashboard");
export async function generateDashboard(outdir: string) {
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
}
if (import.meta.main) await generateDashboard(resolve(root, "src/generated"));
