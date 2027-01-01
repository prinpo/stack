import type { DevEnvironment, Plugin, Rolldown } from "vite";

import { hash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { dirname, extname, isAbsolute, relative, resolve } from "node:path";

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
    case "assets":
    case "browser-log":
    case "config":
    case "database":
    case "email":
    case "jobs":
    case "openapi":
    case "readiness":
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

function physicalPath(file: string) {
  return existsSync(file) ? realpathSync.native(file) : file;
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

// Vite can inline HTML and CSS assets directly, without a JS module load.
// Skip comments, CSS strings, and script contents that only mention an asset.
function* cssUrls(code: string) {
  const tokens =
    /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:\burl\(\s*|@import\s+(?!url\())(?:"([^"]+)"|'([^']+)'|([^\s)]+))/gi;
  for (const match of code.matchAll(tokens)) {
    const url = match[1] ?? match[2] ?? match[3];
    if (url) yield url;
  }
}

function* htmlUrls(html: string) {
  const tags =
    /<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script\s*>|<(?:audio|embed|img|image|input|link|object|source|track|use|video|meta)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  for (const [tag] of html.matchAll(tags)) {
    if (/^<(?:!|script)/i.test(tag)) continue;
    if (/^<meta/i.test(tag) && !/\b(?:og:|twitter:image|msapplication-)/i.test(tag)) continue;
    const attributes = /\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
    for (const [, name, dq, sq, bare] of tag.matchAll(attributes)) {
      const value = dq ?? sq ?? bare;
      if (/^(?:src|href|xlink:href|data|poster|content)$/i.test(name)) yield value;
      if (/^(?:image)?srcset$/i.test(name))
        for (const candidate of value.split(",")) yield candidate.trim().split(/\s/)[0];
    }
  }
}

function localAsset(url: string, decode = true) {
  if (!url || /^(?:[\w+.-]+:|\/\/|#)/.test(url)) return;
  if (!decode) return url;
  try {
    return decodeURI(url);
  } catch {
    return;
  }
}

async function serverOnlyFilter(root: string, patterns: readonly string[]) {
  if (!patterns.length) return;
  const { createFilter, searchForWorkspaceRoot } = await import("vite");
  const workspace = searchForWorkspaceRoot(root);
  // Anchor leading globstars too, so parent directory names cannot match a rule.
  const globs = patterns.map((pattern) => {
    if (!pattern.trim() || pattern.startsWith("!"))
      throw new Error("importProtection.serverOnly expects non-empty, positive file globs.");
    return pattern.startsWith("**") ? "./" + pattern : pattern;
  });
  const appFiles = createFilter(globs, undefined, { resolve: root });
  if (workspace === root) return appFiles;
  const workspaceFiles = createFilter(globs, undefined, { resolve: workspace });
  return (file: string) => appFiles(file) || workspaceFiles(file);
}

/** Let Vite resolve runtime edges after TS erasure and Router splitting. */
export function importProtection(
  profile: () => string | undefined,
  serverEnv?: string,
  serverOnly: readonly string[] = [],
): Plugin {
  const parents = new Map<string, string>();
  let root: string;
  let privateEnv: Set<string>;
  let serverTree: string;
  let preserveSymlinks: boolean;
  let publicFiles: Promise<string[]> | undefined;
  let protectedFile: ((file: string) => boolean) | undefined;

  // A preserved workspace symlink looks like an installed dependency.
  function dependency(id: string) {
    if (!id.includes("/node_modules/")) return false;
    if (!preserveSymlinks || !isAbsolute(id)) return true;
    return physicalPath(clean(id)).includes("/node_modules/");
  }

  function privateConfig(file: string) {
    if (file.includes("/env/server/")) return true;
    for (const dir of privateEnv) {
      if (
        file === dir ||
        (file.startsWith(dir + "/") && (dir !== root || /\/\.env(?:\.|$)/.test(file)))
      )
        return true;
    }
    return false;
  }

  async function serverPath(file: string, fromApp: boolean, resolved: string) {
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
    if (
      /\/src\/server(?:$|\/|\.[cm]?[jt]sx?$)|\.server\.[^/.]+$/.test(path) ||
      file.startsWith(serverTree + "/") ||
      protectedFile?.(file) ||
      privateConfig(file)
    )
      return true;
    if (path.includes("/" + generatedEnvDirectory + "/")) {
      const client = resolve(root, "env/client");
      if (!existsSync(client)) return true;
      publicFiles ??= preflightCodegen([client], profile(), true, root);
      return !(await publicFiles).includes(resolved);
    }
    return false;
  }

  // Vite may discard the requested path when following a link, or leave
  // the physical path hidden when preserveSymlinks is enabled. Check both.
  async function serverFile(id: string, source?: string, importer?: string, fromApp = false) {
    const file = clean(id);
    if (!isAbsolute(file)) return;
    if (await serverPath(file, fromApp, file)) return file;
    if (fromApp || preserveSymlinks || !dependency(file)) {
      const physical = physicalPath(file);
      if (physical !== file && (await serverPath(physical, fromApp, physical))) return physical;
    }
    if (!source || !importer) return;
    const request = clean(source);
    let logical: string;
    if (request.startsWith(".")) logical = resolve(dirname(clean(importer)), request);
    else if (request.startsWith("/@fs/")) logical = request.slice(4);
    else if (isAbsolute(request))
      logical =
        request.startsWith(root + "/") || existsSync(request)
          ? request
          : resolve(root, "src", "." + request);
    else return;
    if (logical === file || file === logical + extname(file)) return;
    if (!existsSync(logical) && existsSync(logical + extname(file))) logical += extname(file);
    if (await serverPath(logical, fromApp, file)) return logical;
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
      target.includes("/" + generatedEnvDirectory + "/") || privateConfig(target)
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
    // Vite keys its prebundle cache on plugin names. A new rule must invalidate old bundles.
    name:
      "prinpo:protect-optimized-imports:" +
      hash("sha256", JSON.stringify([serverEnv, serverOnly])).slice(0, 12),
    async resolveId(source, importer, options) {
      if (!importer || (source.startsWith(".") && dependency(importer))) return;
      const resolved = await this.resolve(source, importer, options);
      if (resolved && !resolved.external) {
        const denied = await serverFile(resolved.id, source, importer);
        if (denied) return { id: denied, external: "absolute" };
      }
      return resolved;
    },
  };

  return {
    name: "prinpo:import-protection",
    enforce: "pre",
    applyToEnvironment: (environment) =>
      environment.config.consumer === "client" || !!process.env._STACK_STATIC_RENDERER,
    configEnvironment(name, config) {
      if ((config.consumer ?? name) !== "client") return;
      return {
        optimizeDeps: {
          exclude: ["@prinpo/stack"],
          rolldownOptions: { plugins: [optimizerPlugin] },
        },
      };
    },
    async configResolved(config) {
      root = dirname(config.root);
      protectedFile = await serverOnlyFilter(root, serverOnly);
      privateEnv = new Set([resolve(root, "env/server")]);
      if (serverEnv) privateEnv.add(resolve(root, serverEnv));
      for (const path of privateEnv) privateEnv.add(physicalPath(path));
      serverTree = physicalPath(resolve(root, "src/server"));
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
      // Rolldown's virtual SSR runtime imports createRequire for CJS interop.
      if (
        this.environment.config.consumer === "server" &&
        importer?.startsWith("\0") &&
        source === "node:module"
      )
        return;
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
      const denied = await serverFile(target, source, importer, true);
      if (denied) fail(source, denied, importer, dev?.moduleGraph);
      // During a build Rolldown hasn't populated importers yet. Keep one path per module.
      if (!dev && !parents.has(resolved.id)) parents.set(resolved.id, importer);
      return resolved;
    },
    transformIndexHtml: {
      order: "pre",
      async handler(html, { filename }) {
        for (const candidate of htmlUrls(html)) {
          const url = localAsset(candidate);
          if (!url) continue;
          const file = url.startsWith("/")
            ? resolve(root, "src", "." + url)
            : resolve(dirname(filename), url);
          const denied = await serverFile(file, url, filename, true);
          if (denied) fail(url, denied, filename);
        }
      },
    },
    transform: {
      filter: {
        code: /new\s+URL\s*\(|url\(|@import/i,
        id: /\.(?:[cm]?[jt]sx?|css|scss|sass|less|styl|pcss)(?:\?|$)/,
      },
      async handler(code, id) {
        if (dependency(id)) return;
        const css = /\.(?:css|scss|sass|less|styl|pcss)(?:\?|$)/.test(id);
        if (!css && !code.includes("import.meta.url")) return;
        const urls = css ? cssUrls(code) : await assetUrls(code, id);
        for (const candidate of urls) {
          const url = localAsset(candidate, css);
          if (!url) continue;
          const file = (await this.resolve(url, id))?.id ?? resolve(dirname(id), url);
          const denied = await serverFile(file, url, id, true);
          if (denied)
            fail(
              url,
              denied,
              id,
              this.environment.mode === "dev" ? this.environment.moduleGraph : undefined,
            );
        }
      },
    },
    async load(id) {
      // Entries and direct dev requests can arrive without an importer.
      const denied = await serverFile(id);
      if (denied) fail(display(id), denied);
    },
  };
}
