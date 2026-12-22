import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { version } from "../../package.json";
import { acceptsPin, bunVersionIssue } from "./init/dependencies";
import toolchain from "./init/toolchain.json";
import {
  dependenciesOf,
  manifestAt,
  requirements,
  workspaceMembers,
  workspaceRoot,
} from "./workspace";

function textFile(path: string) {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

export function workspaceDoctor(json: boolean) {
  const workspace = workspaceRoot();
  if (!workspace) throw new Error("Run stack doctor --workspace in a Bun workspace.");
  const members = workspaceMembers(workspace);
  const applications: {
    name: string;
    path: string;
    portless?: string;
    report?: Record<string, { enabled: boolean }>;
  }[] = [];
  const packages = new Set<string>();
  const issues: string[] = [];
  const root = manifestAt(workspace.root);
  const bunIssue = bunVersionIssue(root);
  if (bunIssue) issues.push(bunIssue);
  const claims = new Map<string, string>();
  const claim = (key: string, name: string) => {
    const previous = claims.get(key);
    if (previous && previous !== name) issues.push(`Duplicate ${key}: ${previous}, ${name}`);
    claims.set(key, name);
  };
  for (const member of members) {
    const { dir, name, manifest } = member;
    const path = relative(workspace.root, dir);
    claim("workspace package " + name, path);
    const deps = requirements(manifest);
    if (!deps["@prinpo/stack"]) continue;
    for (const [dep, pin] of Object.entries({
      "@prinpo/stack": version,
      "vite-plus": toolchain["vite-plus"],
      vite: toolchain.vite,
      react: toolchain.react,
      "react-dom": toolchain["react-dom"],
    })) {
      const declared = root.overrides?.[dep] ?? deps[dep];
      const range = declared === "catalog:" ? workspace.catalog[dep] : declared;
      if (
        deps[dep] &&
        (!range ||
          (!acceptsPin(dep, pin, range) &&
            !range.startsWith("file:") &&
            !range.startsWith("workspace:")))
      )
        issues.push(
          `${name}: expected ${dep} compatible with ${pin}, found ${range ?? "missing catalog entry"}`,
        );
    }
    const shared = dependenciesOf(member, members);
    for (const dep of shared) packages.add(dep.name);
    for (const pkg of [member, ...shared])
      for (const [key, value] of Object.entries(requirements(pkg.manifest)))
        if (value.startsWith("workspace:") && !members.some((m) => m.name === key))
          issues.push(`${pkg.name}: missing workspace dependency ${key}`);
    const dev = manifest.scripts?.dev ?? "";
    if (
      ![
        "src/index.html",
        "src/server/index.ts",
        "src/server/worker.ts",
        "stack.config.ts",
        "index.html",
      ].some((file) => existsSync(join(dir, file))) &&
      !/\bstack dev\b/.test(dev)
    ) {
      packages.add(name);
      continue;
    }
    const result = Bun.spawnSync(
      [process.execPath, "--no-env-file", join(import.meta.dir, "main.ts"), "doctor", "--json"],
      { cwd: dir },
    );
    let report;
    try {
      if (result.stdout.length)
        report = JSON.parse(result.stdout.toString().trim().split("\n").at(-1)!);
    } catch {
      issues.push(`${name}: could not read doctor output in ${path}`);
    }
    if (!result.success)
      issues.push(
        `${name}: ${result.stderr.toString().trim() || "application checks failed (run stack doctor in " + path + ")"}`,
      );
    try {
      if ((Bun.TOML.parse(textFile(join(dir, "bunfig.toml"))) as { env?: boolean }).env !== false)
        issues.push(`${name}: set env = false in bunfig.toml`);
    } catch {
      issues.push(`${name}: invalid bunfig.toml`);
    }
    const portless = dev.match(/\bportless\s+(?:--name\s+)?([\w.-]+)/)?.[1];
    if (portless) claim("Portless name " + portless.toLowerCase(), name);
    else if (/\bstack dev\b/.test(dev)) {
      if (report?.frontend?.enabled) {
        const vite = textFile(join(dir, "vite.config.ts"));
        claim(
          "port " + (vite.match(/server\s*:\s*\{[^}]*?\bport\s*:\s*(\d+)/)?.[1] ?? "5173"),
          name + " frontend",
        );
      }
      if (report?.backend?.enabled) {
        const env = [".env", ".env.local", ".env.development", ".env.development.local"]
          .map((file) => textFile(join(dir, "env/server", file)))
          .join("\n");
        claim(
          "port " +
            (dev.match(/\bPORT=(\d+)/)?.[1] ??
              [...env.matchAll(/^PORT=(\d+)\s*$/gm)].at(-1)?.[1] ??
              "3000"),
          name + " backend",
        );
      }
    }
    applications.push({ name, path, portless, report });
  }
  const libraries = [...packages]
    .filter((name) => !applications.some((app) => app.name === name))
    .sort();
  if (json)
    console.log(
      JSON.stringify({ applications, packages: libraries, issues: [...new Set(issues)] }),
    );
  else {
    for (const { name, report, portless } of applications)
      console.log(
        name,
        ["frontend", "backend", "worker"].filter((key) => report?.[key]?.enabled).join(" + "),
        portless ?? "",
      );
    console.log("Shared packages:", libraries.join(", ") || "none");
    for (const issue of new Set(issues)) console.error(issue);
  }
  if (issues.length) process.exitCode = 1;
}
