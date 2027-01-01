import { hash } from "node:crypto";
import { existsSync, lstatSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

import type { StaticSite } from "../static";
import type { render } from "../static/render";

import { clientFiles } from "../client-files";
import { createLocalizedSitemap } from "../i18n/sitemap";
import { pageDocument } from "../static/document";
import { type PageManifest, pageFile, pageManifest, redirectStatus } from "../static/manifest";
import { inventorySchema, pagePaths } from "../static/paths";

function sitemap(origin: string, pages: string[], alternates: Record<string, string>[]) {
  const remaining = new Set(pages);
  for (const group of alternates) {
    const paths = Object.entries(group).filter(([locale]) => locale !== "x-default");
    if (
      !paths.length ||
      (Object.hasOwn(group, "x-default") && !paths.some(([, path]) => path === group["x-default"]))
    )
      throw new Error("Missing localized pages for sitemap group");
    for (const [locale, path] of paths) {
      if (new Intl.Locale(locale).baseName !== locale || !remaining.delete(path))
        throw new Error("Invalid or duplicate localized sitemap path: " + path);
    }
  }
  return createLocalizedSitemap(origin, [...remaining, ...alternates]);
}

// Run in a disposable process without deployment env or application preloads.
// Router serializes Date.now() in match freshness data. Give static data a
// reproducible timestamp, leaving startup and the client's clock untouched.
async function generate(directory: string, client: string) {
  const timestamp = Number(process.env.SOURCE_DATE_EPOCH ?? 0) * 1000;
  if (!Number.isSafeInteger(timestamp) || timestamp < 0)
    throw new Error("Invalid SOURCE_DATE_EPOCH");
  Date.now = () => timestamp;

  const { default: site }: { default: StaticSite } = await import(join(directory, "site.mjs"));
  if (!site || typeof site.getRouter !== "function")
    throw new Error("Expected a default static site in src/site.ts");
  const origin = new URL(site.origin);
  if (!["https:", "http:"].includes(origin.protocol) || origin.origin !== site.origin)
    throw new Error("Static site origin must be a bare HTTP(S) origin");
  const { render: request }: { render: typeof render } = await import(
    join(directory, "renderer.mjs")
  );
  const file = join(directory, "pages.mjs");
  const options = inventorySchema.parse(
    existsSync("src/prerender.ts") ? (await import(file)).default : {},
  );
  const discovery = site.getRouter();
  const paths = pagePaths(discovery, options);
  const routers = new WeakSet([discovery]);
  const freshSite = {
    origin: site.origin,
    getRouter() {
      const router = site.getRouter();
      if (routers.has(router)) throw new Error("getRouter must return a fresh router per page");
      routers.add(router);
      return router;
    },
  };
  const files = new Set<string>();
  for await (const name of clientFiles(client)) files.add(name.toLowerCase());
  if (
    ["sitemap.xml", "sitemap.xml.gz", "sitemap.xml.br"].some((name) => files.has(name)) ||
    existsSync(join(client, pageManifest))
  )
    throw new Error("Reserved static sitemap or manifest already exists");
  if (
    !lstatSync(join(client, ".vite")).isDirectory() ||
    !lstatSync(join(client, "index.html")).isFile()
  )
    throw new Error("Expected a Vite index.html shell");
  const shell = await readFile(join(client, "index.html"), "utf8");
  const manifest: PageManifest = {
    version: 1,
    pages: {},
    redirects: {},
    sitemap: "",
    spa: options.spa,
    shell: options.spa.length ? shell : undefined,
  };
  for (const { path, routeId } of paths) {
    try {
      const file = pageFile(path);
      const lower = file.toLowerCase();
      // Vite plugins may emit links. Never follow one while creating nested output.
      let directory = client;
      for (const segment of file.split("/").slice(0, -1)) {
        directory = join(directory, segment);
        const entry = lstatSync(directory, { throwIfNoEntry: false });
        if (entry && !entry.isDirectory())
          throw new Error("Invalid output directory: " + relative(client, directory));
      }
      if (
        (path !== "/" && (files.has(path.slice(1).toLowerCase()) || files.has(lower))) ||
        files.has(lower + ".br") ||
        files.has(lower + ".gz")
      )
        throw new Error("Page collides with a public asset or compressed variant");
      const response = await request(freshSite, path, routeId);
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location || path === "/") throw new Error("Invalid static redirect");
        manifest.redirects[path] = { status: redirectStatus.parse(response.status), location };
        continue;
      }
      if (response.status !== 200) throw new Error("Router returned HTTP " + response.status);
      const html = pageDocument(shell, await response.text(), site.origin + path);
      manifest.pages[path] = hash("sha256", html);
      await mkdir(join(client, dirname(file)), { recursive: true });
      await writeFile(join(client, file), html, { flag: path === "/" ? "w" : "wx" });
    } catch (error) {
      throw new Error(
        `Cannot prerender ${path}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }
  const xml = sitemap(site.origin, Object.keys(manifest.pages), options.alternates);
  manifest.sitemap = hash("sha256", xml);
  await writeFile(join(client, "sitemap.xml"), xml, { flag: "wx" });
  await writeFile(join(client, pageManifest), JSON.stringify(manifest) + "\n", { flag: "wx" });
}

if (import.meta.main) {
  try {
    await generate(process.argv[2], process.argv[3]);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
