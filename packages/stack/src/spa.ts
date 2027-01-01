import { createHash } from "node:crypto";

import { apiPrefix as normalizeApiPrefix } from "./api-prefix";
import { staticAssets } from "./static-assets";
import { inSpa, pageFile, readPages } from "./static/manifest";

export interface ServeAppPluginsOptions {
  /** Browser build directory, relative to the server's working directory. */
  assets?: string;
  /** Reserved API namespace. Unknown API paths never return the app shell. */
  apiPrefix?: string;
  /** Prepare each HTML document once at startup. Assets on disk remain unchanged. */
  transformIndexHtml?: (html: string) => string | Promise<string>;
  /** Inspect the final HTML and quoted CSP script sources after environment injection. */
  onHtmlReady?: (document: {
    html: string;
    /** Generated path, or undefined for the SPA shell. */
    path?: string;
    inlineScriptHashes: readonly string[];
  }) => void | Promise<void>;
}

function inlineScriptHashes(html: string) {
  const hashes = new Set<string>();
  let source = "";
  new HTMLRewriter()
    .on("script:not([src])", {
      element(script) {
        source = "";
        script.onEndTag(() => {
          if (!source) return;
          // The HTML tokenizer normalizes line endings before CSP checks the script text.
          const digest = createHash("sha256")
            .update(source.replace(/\r\n?/g, "\n"))
            .digest("base64");
          hashes.add(`'sha256-${digest}'`);
        });
      },
      text(chunk) {
        source += chunk.text;
      },
    })
    .transform(html);
  return [...hashes];
}

/** Both HTTP hosts use the same path policy, representation selection and prepared shell. */
export async function createSpaHandler({
  assets = "dist/client",
  apiPrefix,
  transformIndexHtml,
  onHtmlReady,
}: ServeAppPluginsOptions) {
  const prefix = normalizeApiPrefix(apiPrefix);
  const pages = readPages(assets);
  const files = await staticAssets(
    assets,
    new Set([...(pages?.documents.keys() ?? [])].map(pageFile)),
  );
  if (!pages && files.html.includes("data-stack-page")) {
    let generated = false;
    new HTMLRewriter()
      .on("div#root[data-stack-page]", {
        element() {
          generated = true;
        },
      })
      .transform(files.html);
    if (generated) throw new Error("Missing static page manifest. Run stack build.");
  }
  async function prepare(source: string, path?: string) {
    const html = transformIndexHtml ? await transformIndexHtml(source) : source;
    await onHtmlReady?.({
      html,
      ...(path ? { path } : {}),
      inlineScriptHashes: inlineScriptHashes(html),
    });
    const headers = {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": String(Buffer.byteLength(html)),
      "Cache-Control": transformIndexHtml ? "no-store" : "no-cache",
    };
    return (request: Request) => new Response(request.method === "HEAD" ? null : html, { headers });
  }
  const documents = new Map<string, Awaited<ReturnType<typeof prepare>>>();
  if (pages) {
    for (const path of [...pages.documents.keys(), ...pages.redirects.keys(), ...pages.spa])
      if (path === prefix || path.startsWith(prefix + "/"))
        throw new Error("Static page conflicts with API prefix: " + path);
    for (const [path, html] of pages.documents) {
      documents.set(path, await prepare(html, path));
    }
    pages.documents.clear();
  }
  const shell = pages ? pages.shell : files.html;
  const fallback = shell === undefined ? undefined : await prepare(shell);
  return async (request: Request) => {
    if (request.method !== "GET" && request.method !== "HEAD") return;
    const url = new URL(request.url);
    let path: string;
    try {
      path = decodeURIComponent(url.pathname);
      if (pages && (path.includes("//") || /%2f/i.test(url.pathname))) return;
      if (!pages) path = path.replace(/\/{2,}/g, "/");
    } catch {
      return new Response("Invalid URL", { status: 400 });
    }
    if (
      path === prefix ||
      path.startsWith(prefix + "/") ||
      /[\\\0]/.test(path) ||
      path.split("/").some((part) => part.startsWith(".") && part !== ".well-known")
    )
      return;
    if (pages) {
      const clean = path.endsWith("/index.html")
        ? path.slice(0, -11) || "/"
        : path.endsWith("/")
          ? path.slice(0, -1) || "/"
          : path;
      const redirect = pages.redirects.get(clean);
      const page = documents.get(clean);
      if (redirect || (page && clean !== url.pathname))
        return new Response(null, {
          status: redirect?.status ?? 308,
          headers: { Location: (redirect?.location ?? clean) + url.search },
        });
      if (page) return page(request);
    }
    if (path !== "/" && path !== "/index.html") {
      const file = await files.serve(request, path);
      if (file) return file;
      if (!request.headers.get("accept")?.includes("text/html") || /\.[^/]+$/.test(path)) return;
    }
    if (!pages || inSpa(path, pages.spa)) return fallback?.(request);
  };
}
