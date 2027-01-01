const browserImports = `import { stack } from "@prinpo/stack/vite";
import { existsSync } from "node:fs";
`;
const plugins = `  plugins:
    !process.env.VITEST && existsSync(new URL("./src/index.html", import.meta.url))
      ? stack({
          api: existsSync(new URL("./src/server/index.ts", import.meta.url)) ? true : undefined,
        })
      : [],
`;
const staged = `  staged: { "*": "bun --bun vp check --fix --no-error-on-unmatched-pattern" },
`;
const generated = `const generated = ["**/auth.generated.ts", "**/routeTree.gen.ts", "src/env-gen/**", "migrations/**/snapshot.json"];

`;
const tooling = `  lint: {
    ignorePatterns: generated,
    options: { typeAware: true, typeCheck: true },
    rules: { "sort-imports": ["warn", { ignoreDeclarationSort: true }] },
  },
  fmt: {
    ignorePatterns: generated,
    sortImports: {
      groups: [
        "type-import", ["value-builtin", "value-external"], "type-internal", "value-internal",
        ["type-parent", "type-sibling", "type-index"], ["value-parent", "value-sibling", "value-index"], "unknown",
      ],
    },
  },
`;
export function viteConfig(browser: boolean, workspace: boolean, shared: boolean) {
  return `${browser ? browserImports : ""}import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

${shared ? "" : generated}export default defineConfig({
${browser ? plugins : ""}${workspace ? "" : staged}  test: {
    pool: "threads",
    root: fileURLToPath(new URL(".", import.meta.url)),
    include: ["src/**/*.{test,spec}.{ts,tsx,js,jsx}", "tests/**/*.{test,spec}.{ts,tsx,js,jsx}"],
    passWithNoTests: true,
  },
${shared ? "" : tooling}});
`;
}
