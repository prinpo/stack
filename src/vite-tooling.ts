/** Spread into a Vite+ config, or merge individual settings with workspace policy. */
export function stackTooling() {
  const ignorePatterns = [
    "**/auth.generated.ts",
    "**/routeTree.gen.ts",
    "**/src/env-gen/**",
    "**/migrations/**/snapshot.json",
  ];
  return {
    fmt: { ignorePatterns },
    lint: {
      ignorePatterns,
      options: { typeAware: true, typeCheck: true },
      rules: {
        "sort-imports": ["warn", { ignoreDeclarationSort: true }] as [
          "warn",
          { ignoreDeclarationSort: boolean },
        ],
      },
    },
  };
}

/** Opt-in Oxlint no-restricted-imports options for Stack applications. */
export function stackImports() {
  const imports: Record<string, string> = {
    "@tanstack/react-router": "react",
    "@tanstack/react-query": "query",
    "@elysiajs/eden": "client",
    elysia: "server",
    "drizzle-orm": "database",
    bullmq: "jobs",
    evlog: "logger",
    "better-auth": "auth",
    "better-auth/api": "auth/api",
    "better-auth/cookies": "auth/cookies",
    "better-auth/social-providers": "auth/social-providers",
    "better-auth/client": "auth/client",
    "better-auth/react": "auth/react",
    "better-auth/plugins": "auth/plugins",
    "better-auth/client/plugins": "auth/client/plugins",
    "better-auth/plugins/organization": "auth/plugins/organization",
    "better-auth/plugins/magic-link": "auth/plugins/magic-link",
    "better-auth/plugins/email-otp": "auth/plugins/email-otp",
    "@better-auth/drizzle-adapter/relations-v2": "auth/adapters/drizzle",
  };
  return {
    paths: Object.entries(imports).map(([name, block]) => ({
      name,
      message: `Use @prinpo/stack/${block}.`,
    })),
    patterns: [{ group: ["drizzle-orm/*"], message: "Use @prinpo/stack/database/<subpath>." }],
  };
}
