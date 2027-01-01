import { chmod, copyFile, cp, mkdir, readdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { version } from "./package.json";

const embedded = process.argv[2] === "--embed";
const outdir = embedded ? process.argv[3] : resolve("dist");
if (!embedded) await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });
for (const file of ["index.html", "prinpo-light.svg", "prinpo-dark.svg"])
  await copyFile(join("assets", file), join(outdir, file));

const packages = new Set<string>();
async function bundle(entry: string, name: string, target: "bun" | "browser") {
  const result = await Bun.build({
    entrypoints: [entry],
    target,
    outdir,
    naming: name,
    metafile: true,
    minify: target === "browser",
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "process.env.WORKERS_BUILD": JSON.stringify(embedded ? "cli" : "service"),
      "process.env.WORKERS_VERSION": JSON.stringify(version),
    },
  });
  for (const output of Object.values(result.metafile!.outputs)) {
    for (const path of Object.keys(output.inputs)) {
      const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(path);
      if (match) packages.add(resolve(match[1]));
    }
  }
}

await bundle("src/main.tsx", "dashboard.js", "browser");
await Bun.$`bun --bun tailwindcss -i src/dashboard.css -o ${outdir}/dashboard.css --minify`;
if (embedded) {
  await cp("src/shared", outdir, { recursive: true });
} else {
  await bundle("src/service.ts", "workers-dashboard.js", "bun");
  await chmod(join(outdir, "workers-dashboard.js"), 0o755);
}

for (const name of ["tailwindcss", "tw-animate-css"])
  packages.add(dirname(fileURLToPath(import.meta.resolve(name + "/package.json"))));

const notices = [
  await Bun.file("THIRD_PARTY_LICENSES").text(),
  "Stack includes a modified eden-tanstack-react-query v0.5.0 by Ilya Zhidkov and contributors (Copyright 2025 Ilya Zhidkov). Adapted for Stack with scoped query keys. Apache-2.0.",
  await Bun.file("EDEN_LICENSE").text(),
];
for (const directory of [...packages].sort()) {
  const { name, version } = await Bun.file(join(directory, "package.json")).json();
  const licenses = (await readdir(directory)).filter((file) =>
    /^(license|licence|notice|copyright)([.-]|$)/i.test(file),
  );
  if (!licenses.length) throw new Error("Missing license for " + name);
  notices.push(name + " " + version);
  for (const file of licenses.sort()) notices.push(await Bun.file(join(directory, file)).text());
}
await Bun.write(join(outdir, "THIRD_PARTY_LICENSES"), notices.join("\n\n"));
