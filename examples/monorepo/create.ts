import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { version } from "../../packages/stack/package.json";
import { projectDependencies } from "../../packages/stack/src/cli/init/dependencies";
import { writeProject } from "../../packages/stack/src/cli/init/project";
import toolchain from "../../packages/stack/src/cli/init/toolchain.json";
import { preparePackage } from "../../scripts/release/package";

// Use the checkout's actual release tarball in a separate Bun workspace.
const root = await mkdtemp(join(tmpdir(), "stack-monorepo-"));
console.log(root);
const tarball = await preparePackage(root, version);
const write = (file: string, value: string | object) =>
  Bun.write(
    join(root, file),
    typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n",
  );
await write("package.json", {
  private: true,
  workspaces: ["apps/*", "packages/*"],
  catalog: {
    react: toolchain.react,
    "react-dom": toolchain["react-dom"],
    "vite-plus": toolchain["vite-plus"],
    vite: toolchain.vite,
  },
  overrides: { vite: "catalog:" },
  scripts: { dev: "bun run --filter './apps/*' dev" },
});
for (const name of ["ui", "messages"]) {
  await write(`packages/${name}/package.json`, {
    name: "@demo/" + name,
    private: true,
    type: "module",
    exports: "./index.ts",
  });
}
await write("packages/ui/index.ts", 'export const heading = "Shared UI";\n');
await write("packages/messages/index.ts", 'export const message = "Shared server message";\n');
for (const [name, kind] of [
  ["shop", "fullstack"],
  ["admin", "fullstack"],
  ["gallery", "frontend"],
  ["api", "backend"],
] as const) {
  const directory = join(root, "apps", name);
  await mkdir(directory, { recursive: true });
  const pins = projectDependencies(name, kind);
  pins.dependencies["@prinpo/stack"] = "file:../../" + basename(tarball);
  if (kind !== "backend") {
    pins.dependencies["@demo/ui"] = "workspace:*";
    pins.dependencies.react = pins.dependencies["react-dom"] = "catalog:";
  }
  if (kind !== "frontend") {
    pins.dependencies["@demo/messages"] = "workspace:*";
    await write(
      `apps/${name}/env/server/.env.schema`,
      "# @generateTsTypes(path=../../src/env-gen/server.ts, exposeEnv=local, icons=false)\n# ---\n",
    );
  }
  pins.devDependencies.vite = pins.devDependencies["vite-plus"] = "catalog:";
  await writeProject({ directory, name, kind, workspace: root, portless: true, pins, editors: [] });
  if (kind !== "backend")
    await write(
      `apps/${name}/src/routes/index.tsx`,
      `
import { heading } from "@demo/ui";
import { createFileRoute } from "@prinpo/stack/react";
export const Route = createFileRoute("/")({ component: () => <h1>${name} · {heading}</h1> });
`,
    );
  if (kind !== "frontend")
    await write(
      `apps/${name}/src/server/app.ts`,
      `
import { message } from "@demo/messages";
import { ENV } from "../env-gen/server";
import { Elysia } from "@prinpo/stack/server";
export const app = new Elysia().get("/api/health", () => ({ app: "${name}", message, origin: ENV.APP_ORIGIN }));
`,
    );
}
// A periodic task exercises worker restarts without requiring Redis.
await write(
  "apps/shop/src/server/worker.ts",
  `
import { message } from "@demo/messages";
function report() { console.log("shop worker", message); }
report();
setInterval(report, 30000);
`,
);
for (const cmd of [
  ["bun", "install"],
  ...["shop", "admin", "api"].map((name) => [
    "bun",
    "run",
    "--cwd",
    "apps/" + name,
    "stack",
    "env",
    "codegen",
    "--server",
  ]),
  ["bun", "run", "--filter", "./apps/*", "fmt"],
  ["bun", "run", "--cwd", "apps/shop", "stack", "doctor", "--workspace"],
]) {
  const result = Bun.spawnSync(cmd, { cwd: root, stdout: "inherit", stderr: "inherit" });
  if (!result.success) process.exit(result.exitCode);
}
console.log(`Run cd ${root} && bun run dev`);
