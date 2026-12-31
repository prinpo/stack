import { createHash } from "node:crypto";

import { apiPrefix as normalizeApiPrefix } from "./api-prefix";
import { staticAssets } from "./static-assets";

export interface ServeAppPluginsOptions {
  /** Browser build directory, relative to the server's working directory. */
  assets?: string;
  /** Reserved API namespace. Unknown API paths never return the app shell. */
  apiPrefix?: string;
  /** Prepare the HTML shell once at startup. Assets on disk remain unchanged. */
  transformIndexHtml?: (html: string) => string | Promise<string>;
  /** Inspect the final HTML and quoted CSP script sources after environment injection. */
  onHtmlReady?: (document: {
    html: string;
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
  const files = await staticAssets(assets);
  const html = transformIndexHtml ? await transformIndexHtml(files.html) : files.html;
  await onHtmlReady?.({ html, inlineScriptHashes: inlineScriptHashes(html) });
  const headers = {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(html)),
    "Cache-Control": transformIndexHtml ? "no-store" : "no-cache",
  };
  return async (request: Request) => {
    if (request.method !== "GET" && request.method !== "HEAD") return;
    let path: string;
    try {
      path = decodeURIComponent(new URL(request.url).pathname).replace(/\/{2,}/g, "/");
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
    if (path !== "/" && path !== "/index.html") {
      const file = await files.serve(request, path);
      if (file) return file;
      if (!request.headers.get("accept")?.includes("text/html") || /\.[^/]+$/.test(path)) return;
    }
    return new Response(request.method === "HEAD" ? null : html, { headers });
  };
}
