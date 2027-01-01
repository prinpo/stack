import type { PluginOption } from "vite";

import { createRouterPluginContext } from "@tanstack/router-plugin/context";
import {
  type Config as RouterConfig,
  tanStackRouterCodeSplitter,
} from "@tanstack/router-plugin/vite";
import react, { type Options as ReactOptions } from "@vitejs/plugin-react";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { apiProxyPattern } from "./api-prefix";
import { browserLogPlugin } from "./browser-log/vite";
import { browserModules } from "./browser-modules";
import { readServerConnection } from "./env/server";
import { varlockVitePlugin } from "./env/vite";
import { importProtection } from "./import-protection";
import { viteProjectRoot } from "./project-layout";
import { routerGenerator } from "./router-generator";
import { staticRenderer } from "./static/vite";

export { stackTooling, stackImports } from "./vite-tooling";

export interface StackOptions {
  /** Omit for a frontend-only app. Paths are forwarded without rewriting. */
  api?:
    | true
    | {
        target?: string;
        prefix?: string;
        /** Additional exact paths or namespaces such as /login and /internal/*. */
        routes?: readonly string[];
        serverEnv?: string;
      };
  /** Additional server-only file globs relative to the application or workspace root. */
  importProtection?: { serverOnly?: readonly string[] };
  router?: Omit<Partial<RouterConfig>, "target">;
  react?: ReactOptions;
}

/** React, file-based routes, and an optional same-origin API connection. */
export function stack(options: StackOptions = {}): PluginOption[] {
  const api = options.api === true ? {} : options.api;
  const proxyPattern = apiProxyPattern(api?.prefix, api?.routes);
  let profile: string | undefined;
  let projectRoot: string;
  const router = {
    target: "react" as const,
    autoCodeSplitting: true,
    ...options.router,
  };
  const context = createRouterPluginContext();
  const protect = () =>
    importProtection(() => profile, api?.serverEnv, options.importProtection?.serverOnly);
  return [
    {
      name: "prinpo:source-root",
      enforce: "pre",
      config(config) {
        projectRoot = viteProjectRoot(config.root);
        router.routesDirectory = resolve(
          projectRoot,
          options.router?.routesDirectory ?? "src/routes",
        );
        router.generatedRouteTree = resolve(
          projectRoot,
          options.router?.generatedRouteTree ?? "src/routeTree.gen.ts",
        );
        router.tmpDir = resolve(projectRoot, options.router?.tmpDir ?? ".tanstack/tmp");
        const workerPlugins = config.worker?.plugins;
        return {
          // Vite builds web workers with a separate plugin list.
          worker: {
            plugins: () => [protect(), browserModules(), ...(workerPlugins?.() ?? [])],
          },
          root: resolve(projectRoot, "src"),
          cacheDir: resolve(projectRoot, config.cacheDir ?? "node_modules/.vite"),
          publicDir:
            config.publicDir === false
              ? false
              : resolve(projectRoot, config.publicDir ?? "src/public"),
          build: {
            outDir: resolve(projectRoot, config.build?.outDir ?? "dist/client"),
            emptyOutDir: true,
            ...(process.env._STACK_PRERENDER ? { cssCodeSplit: false } : {}),
          },
        };
      },
    },
    {
      name: "prinpo:static-renderer",
      config(_config, environment) {
        const renderer = process.env._STACK_STATIC_RENDERER;
        if (environment.isSsrBuild && renderer) return staticRenderer(projectRoot, renderer);
      },
    },
    protect(),
    browserModules(),
    varlockVitePlugin({ profile: () => profile, rootDir: () => projectRoot, optional: true }),
    routerGenerator(router, context),
    tanStackRouterCodeSplitter(router, context),
    react(options.react),
    browserLogPlugin(),
    {
      name: "prinpo:stack",
      async config(_config, environment) {
        let target = api?.target;
        if (api && !target && environment.command === "serve") {
          const connection = await readServerConnection({
            root: projectRoot,
            server: api?.serverEnv,
          });
          profile = connection.profile;
          const host = ["0.0.0.0", "::"].includes(connection.host) ? "127.0.0.1" : connection.host;
          const url = new URL("http://127.0.0.1");
          url.hostname = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
          url.port = String(connection.port);
          target = url.origin;
        }
        return {
          resolve: {
            dedupe: ["react", "react-dom"],
            alias: [
              {
                find: /^@tanstack\/react-router$/,
                replacement:
                  typeof Bun === "undefined"
                    ? fileURLToPath(import.meta.resolve("@tanstack/react-router"))
                    : Bun.resolveSync(
                        "@tanstack/react-router",
                        dirname(fileURLToPath(import.meta.url)),
                      ),
              },
            ],
          },
          // Stack's source TSX wrapper is served directly from node_modules in dev.
          // Prebundle its dependencies before the first transform, including Router's
          // transitive CommonJS store shim, rather than relying on scan timing.
          optimizeDeps: { include: ["react-dom/client", "@tanstack/react-router"] },
          server:
            api && target
              ? {
                  proxy: {
                    [proxyPattern]: {
                      target,
                      changeOrigin: true,
                    },
                  },
                }
              : undefined,
        };
      },
    },
  ];
}
