import { globSync, lstatSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

import type { Manifest } from "./workspace";

import { exports as publicExports } from "../../package.json";
import { generatedEnvDirectory } from "../project-layout";
import { stackImports } from "../vite-tooling";
import { sourceImports } from "./import-graph";

export interface Finding {
  area: string;
  message: string;
  file?: string;
}

function inspectSchemas(issues: Finding[]) {
  for (const area of ["client", "server"]) {
    const file = `env/${area}/.env.schema`;
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
    const source = readFileSync(file, "utf8");
    if (area === "server" && /^\s*APP_ORIGIN\s*=/m.test(source))
      issues.push({
        area: "Environment",
        file,
        message:
          "Remove the APP_ORIGIN declaration. Stack defines it. Set explicit values in a profile or the deployment environment.",
      });
    for (const [, args] of source.matchAll(/^\s*#.*?@generate(?:Ts)?Types\(([^)]*)\)/gm)) {
      const path = /\bpath\s*=\s*['"]?([^,'"\s]+)/.exec(args)?.[1];
      const target = path && relative(generatedEnvDirectory, resolve(dirname(file), path));
      if (!target || target === ".." || target.startsWith("../") || path?.includes("$"))
        issues.push({
          area: "Environment",
          file,
          message: `Set a literal generator path inside ${generatedEnvDirectory}/, then run stack env codegen --${area}.`,
        });
    }
  }
}

const replacements = new Map(stackImports().paths.map(({ name, message }) => [name, message]));
replacements.set("nodemailer", "Review the Email Block and @prinpo/stack/email/nodemailer.");
replacements.set("zod", "Review the Forms Block and @prinpo/stack/forms/zod.");

export function inspectSource(manifest: Manifest, issues: Finding[], review: Finding[]) {
  inspectSchemas(issues);
  const seen = new Set<string>();
  const files = globSync(
    ["src/**/*.{ts,tsx,js,jsx,mts,mjs,cts,cjs}", "*.config.{ts,js,mts,mjs,cts,cjs}"],
    {
      exclude: [
        "**/node_modules/**",
        "**/*.d.{ts,mts,cts}",
        "**/*.{test,spec}.*",
        "**/__tests__/**",
        "src/public/**",
      ],
    },
  );
  for (const file of files.sort()) {
    if (!lstatSync(file).isFile()) continue;
    let imports;
    try {
      imports = sourceImports(file);
    } catch {
      issues.push({
        area: "Imports",
        file,
        message: "Could not scan imports. Check this module and retry.",
      });
      continue;
    }
    for (const path of imports) {
      const entry = path.split(/[?#]/, 1)[0];
      if (entry === "varlock/env")
        issues.push({
          area: "Environment",
          file,
          message:
            "Replace varlock/env with @prinpo/stack/env. Regenerate local accessors with stack env codegen.",
        });
      if (
        (entry === "@prinpo/stack" || entry.startsWith("@prinpo/stack/")) &&
        !Object.hasOwn(publicExports, "." + entry.slice("@prinpo/stack".length)) &&
        !entry.startsWith("@prinpo/stack/database/")
      )
        issues.push({
          area: "Imports",
          file,
          message: `Replace the unsupported Stack import ${JSON.stringify(entry)} with a public Block entry from docs/consumer/capabilities.md.`,
        });
      const replacement =
        replacements.get(entry) ??
        (entry.startsWith("drizzle-orm/")
          ? "Use the matching @prinpo/stack/database subpath."
          : undefined);
      if (replacement && !seen.has(entry)) {
        seen.add(entry);
        review.push({
          area: "Blocks",
          file,
          message: `${replacements.has(entry) ? entry : "drizzle-orm"}. ${replacement}`,
        });
      }
      const pkg = entry
        .split("/")
        .slice(0, entry.startsWith("@") ? 2 : 1)
        .join("/");
      if (
        file.startsWith("src/server/") &&
        manifest.devDependencies?.[pkg] &&
        !manifest.dependencies?.[pkg] &&
        !manifest.optionalDependencies?.[pkg] &&
        !seen.has("runtime:" + pkg)
      ) {
        seen.add("runtime:" + pkg);
        review.push({
          area: "Deployment",
          file,
          message: `${pkg} is in devDependencies. Move it to dependencies if this module ships in the server or worker.`,
        });
      }
    }
  }
}
