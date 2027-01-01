import { defineConfig } from "vite-plus";

const integrationTests =
  "packages/stack/tests/{build-cli,cli,cli-compose,cli-upgrade,database,database-diagnostics,env-runtime,env-vite,jobs,jobs-dashboard,jobs-heartbeat,jobs-lifecycle,jobs-regressions,jobs-resilience,jobs-schedules,jobs-startup,jobs-workers,runtime-entries,server-production,static-generation,verify,workspace-dev}.test.ts";
const smokeTests = "tests/package-release.test.ts";

export default defineConfig({
  staged: {
    "*": "vp check --fix --no-error-on-unmatched-pattern",
  },
  test: {
    // Bun's child IPC lacks the channel.unref() that Vitest's forks pool uses.
    pool: "threads",
    projects: [
      {
        test: {
          name: "stack",
          include: [
            "tests/**/*.test.ts",
            "packages/stack/tests/**/*.test.{ts,tsx}",
            "packages/workers-dashboard/*.test.ts",
          ],
          exclude: [
            "packages/stack/tests/eden-query/**",
            "packages/stack/tests/i18n-*.test.tsx",
            integrationTests,
            smokeTests,
          ],
        },
      },
      { test: { name: "integration", include: [integrationTests] } },
      { test: { name: "smoke", include: [smokeTests] } },
      {
        resolve: { conditions: ["browser", "module", "development|production"] },
        test: {
          name: "i18n-browser",
          include: ["packages/stack/tests/i18n-*.test.tsx"],
          server: { deps: { inline: ["gt-react"] } },
        },
      },
      {
        test: {
          name: "eden-query",
          include: ["packages/stack/tests/eden-query/**/*.test.{ts,tsx}"],
          environment: "happy-dom",
          setupFiles: ["./packages/stack/tests/eden-query/test-utils/testing-library.ts"],
        },
      },
    ],
  },
  lint: {
    ignorePatterns: [
      ".agents/**",
      "**/auth.generated.ts",
      "**/routeTree.gen.ts",
      "examples/fullstack/src/env-gen/**",
      "packages/stack/src/database/generated/**",
      "packages/stack/src/generated/**",
    ],
    options: {
      typeAware: true,
      typeCheck: true,
    },
    rules: {
      "sort-imports": ["warn", { ignoreDeclarationSort: true }],
    },
  },
  fmt: {
    ignorePatterns: [
      ".agents/**",
      "**/auth.generated.ts",
      "**/routeTree.gen.ts",
      "examples/fullstack/src/env-gen/**",
      "packages/stack/src/database/generated/**",
      "packages/stack/src/generated/**",
    ],
    sortImports: {
      groups: [
        "type-import",
        ["value-builtin", "value-external"],
        "type-internal",
        "value-internal",
        ["type-parent", "type-sibling", "type-index"],
        ["value-parent", "value-sibling", "value-index"],
        "unknown",
      ],
    },
  },
});
