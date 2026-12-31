import type { DevEnvironment, Plugin, Rolldown } from "vite";

import { existsSync, realpathSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { dirname, isAbsolute, relative, resolve } from "node:path";

import { preflightCodegen } from "./env/graph";
import { generatedEnvDirectory } from "./project-layout";

const stackSource =
  dirname(createRequire(import.meta.url).resolve("@prinpo/stack/package.json")) + "/src/";
const installedSource = "/node_modules/@prinpo/stack/src/";

function serverBlock(path: string) {
  const [block, subpath] = path.split("/");
  switch (block) {
    case "auth":
      return subpath !== "client" && subpath !== "react" && subpath !== "client-plugins";
    case "env":
      return !!subpath;
    case "forms":
      return subpath === "elysia";
    case "i18n":
      return subpath === "server";
    case "logger":
      return subpath !== "client";
    case "browser-log":
    case "config":
    case "database":
    case "email":
    case "jobs":
    case "openapi":
    case "server":
    case "vite":
      return true;
    default:
      return false;
  }
}

function clean(id: string) {
  return id.split(/[?#]/, 1)[0];
}

function serverSpecifier(source: string, dependency: boolean) {
  const id = clean(source);
  return (
    id === "server-only" ||
    (!dependency && (id.startsWith("bun:") || id === "bun" || isBuiltin(id))) ||
    (id.startsWith("@prinpo/stack/") && serverBlock(id.slice("@prinpo/stack/".length)))
  );
}

// Vite reads literal new URL assets outside its module resolution hooks.
async function assetUrls(code: string, id: string) {
  const { parseSync, Visitor } = await import("vite");
  const urls: string[] = [];
  new Visitor({
    NewExpression(node) {
      const [url, base] = node.arguments;
      if (
        node.callee.type !== "Identifier" ||
        node.callee.name !== "URL" ||
        !base ||
        code.slice(base.start, base.end) !== "import.meta.url"
      )
        return;
      if (url.type === "Literal" && typeof url.value === "string") urls.push(url.value);
      if (url.type === "TemplateLiteral" && !url.expressions.length)
        urls.push(url.quasis[0].value.raw);
    },
  }).visit(parseSync(clean(id), code).program);
  return urls;
}

/** Let Vite resolve runtime edges after TS erasure and Router splitting. */
export function importProtection(profile: () => string | undefined, serverEnv?: string): Plugin {
  const parents = new Map<string, string>();
  let root: string;
  let privateEnv: string;
  let preserveSymlinks: boolean;
  let publicFiles: Promise<string[]> | undefined;

  // A preserved workspace symlink looks like an installed dependency.
  function dependency(id: string) {
    if (!id.includes("/node_modules/")) return false;
    if (!preserveSymlinks || !isAbsolute(id) || !existsSync(clean(id))) return true;
    return realpathSync(clean(id)).includes("/node_modules/");
  }

  async function serverFile(id: string, fromApp = false) {
    const file = clean(id);
    if (!isAbsolute(file)) return false;
    const installed = file.lastIndexOf(installedSource);
    if (file.startsWith(stackSource) || installed !== -1) {
      const start = installed === -1 ? stackSource.length : installed + installedSource.length;
      const path = file.slice(start).replace(/\.[cm]?[jt]sx?$/, "");
      return serverBlock(path) || path === "generated/vite";
    }
    // A package can ship native fallbacks alongside browser code. Check its
    // selected entry, but don't apply app naming conventions to its internals.
    if (!fromApp && dependency(file)) return false;
    const path = file.startsWith(root + "/") ? file.slice(root.length) : file;
    if (/\/src\/server(?:\/|\.[cm]?[jt]sx?$)|\.server\.[^/.]+$/.test(path)) return true;
    if (
      path.includes("/env/server/") ||
      file === privateEnv ||
      (file.startsWith(privateEnv + "/") && (privateEnv !== root || /\/\.env(?:\.|$)/.test(file)))
    )
      return true;
    if (path.includes("/" + generatedEnvDirectory + "/")) {
      const client = resolve(root, "env/client");
      if (!existsSync(client)) return true;
      publicFiles ??= preflightCodegen([client], profile(), true, root);
      return !(await publicFiles).includes(file);
    }
    return false;
  }

  function display(id: string) {
    const path = clean(id);
    return isAbsolute(path) ? relative(root, path) : path;
  }

  function fail(
    source: string,
    target: string,
    importer?: string,
    graph?: DevEnvironment["moduleGraph"],
  ): never {
    const chain = new Set<string>();
    let current = importer;
    while (current && !chain.has(current)) {
      chain.add(current);
      current = graph
        ? (graph.getModuleById(current)?.importers.values().next().value?.id ?? undefined)
        : parents.get(current);
    }
    const path = [...new Set([...chain].reverse().map(display))]
      .concat(display(target))
      .join(" -> ");
    const fix =
      target.includes("/" + generatedEnvDirectory + "/") ||
      target.includes("/env/server/") ||
      target.startsWith(privateEnv)
        ? "Use a public accessor generated by env/client. Keep private values on the server."
        : "Move shared values to a browser-safe module and call server code through the API.";
    throw new Error(
      `Server-only import in browser code: ${source}\nImport chain: ${path}\n` +
        `Use import type or export type for contracts. ${fix}`,
    );
  }

  // Keep private modules external to prebundles, including workspace packages
  // reached through installed dependencies. Vite reports them at the import site.
  const optimizerPlugin: Rolldown.Plugin = {
    name: "prinpo:protect-optimized-imports",
    async resolveId(source, importer, options) {
      if (!importer || (source.startsWith(".") && dependency(importer))) return;
      const resolved = await this.resolve(source, importer, options);
      if (resolved && !resolved.external && (await serverFile(resolved.id)))
        return { id: resolved.id, external: "absolute" };
      return resolved;
    },
  };

  return {
    name: "prinpo:import-protection",
    enforce: "pre",
    applyToEnvironment: (environment) => environment.config.consumer === "client",
    configEnvironment(name, config) {
      if ((config.consumer ?? name) !== "client") return;
      return {
        optimizeDeps: {
          exclude: ["@prinpo/stack"],
          rolldownOptions: { plugins: [optimizerPlugin] },
        },
      };
    },
    configResolved(config) {
      root = dirname(config.root);
      privateEnv = resolve(root, serverEnv ?? "env/server");
      preserveSymlinks = config.resolve.preserveSymlinks;
    },
    buildStart() {
      parents.clear();
      publicFiles = undefined;
    },
    async resolveId(source, importer, options) {
      if ("scan" in options && options.scan) return;
      const dev = this.environment.mode === "dev" ? this.environment : undefined;
      const installed = !!importer && dependency(importer);
      if (serverSpecifier(source, installed)) fail(source, source, importer, dev?.moduleGraph);
      if (installed && isAbsolute(source) && (await serverFile(source)))
        fail(display(source), source, importer, dev?.moduleGraph);
      if (installed || !importer) return;
      const resolved = await this.resolve(source, importer, options);
      if (!resolved || resolved.external) return resolved;
      const optimizer = dev?.depsOptimizer;
      const file = clean(resolved.id);
      const target = optimizer?.isOptimizedDepFile(file)
        ? (optimizer.metadata.depInfoList.find((dep) => dep.file === file)?.src ?? file)
        : file;
      if (await serverFile(target, true)) fail(source, target, importer, dev?.moduleGraph);
      // During a build Rolldown hasn't populated importers yet. Keep one path per module.
      if (!dev && !parents.has(resolved.id)) parents.set(resolved.id, importer);
      return resolved;
    },
    transform: {
      filter: { code: /new\s+URL\s*\(/, id: /\.[cm]?[jt]sx?(?:\?|$)/ },
      async handler(code, id) {
        if (dependency(id) || !code.includes("import.meta.url")) return;
        const urls = await assetUrls(code, id);
        for (const url of urls) {
          if (/^(?:\w+:|\/\/)/.test(url)) continue;
          const file = (await this.resolve(url, id))?.id ?? resolve(dirname(id), url);
          if (await serverFile(file, true))
            fail(
              url,
              file,
              id,
              this.environment.mode === "dev" ? this.environment.moduleGraph : undefined,
            );
        }
      },
    },
    async load(id) {
      // Entries and direct dev requests can arrive without an importer.
      if (await serverFile(id)) fail(display(id), id);
    },
  };
}
