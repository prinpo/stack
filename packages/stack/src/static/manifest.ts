import { hash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

export const pageManifest = ".vite/stack-pages.json";

// One canonical spelling maps to one portable output directory. In particular,
// no decoding, normalization or file extension inference is needed at startup.
export function safePagePath(path: string) {
  return (
    path === "/" ||
    (/^\/(?!api(?:\/|$)|assets(?:\/|$)|sitemap\.xml(?:\/|$))[a-z0-9_~-][a-z0-9_~./-]*$/i.test(
      path,
    ) &&
      path
        .slice(1)
        .split("/")
        .every(
          (part) =>
            part &&
            !part.startsWith(".") &&
            !part.endsWith(".") &&
            !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)|\.(?:html?|gz|br)$/i.test(part),
        ))
  );
}

export function pageFile(path: string) {
  return path === "/" ? "index.html" : path.slice(1) + "/index.html";
}

export function inSpa(path: string, prefixes: readonly string[]) {
  return prefixes.some((prefix) => path === prefix || path.startsWith(prefix + "/"));
}

const pathSchema = z.string().refine(safePagePath, "Unsafe static page path");
export const spaSchema = z.array(
  pathSchema.refine((path) => path !== "/", "SPA prefixes must be non-root paths"),
);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const redirectStatus = z.union([
  z.literal(301),
  z.literal(302),
  z.literal(303),
  z.literal(307),
  z.literal(308),
]);
const manifestSchema = z.strictObject({
  version: z.literal(1),
  pages: z.record(pathSchema, digest),
  redirects: z.record(pathSchema, z.strictObject({ location: pathSchema, status: redirectStatus })),
  sitemap: digest,
  spa: spaSchema,
  shell: z.string().optional(),
});
export type PageManifest = z.infer<typeof manifestSchema>;

export function readPages(root: string, required = false) {
  const directory = realpathSync(root);
  function read(name: string) {
    const file = join(directory, name);
    if (realpathSync(file) !== file) throw new Error("Linked static file: " + name);
    return readFileSync(file, "utf8");
  }
  let source;
  try {
    source = read(pageManifest);
  } catch (error) {
    if (!required && (error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new Error("Missing or invalid static page manifest. Run stack build.", { cause: error });
  }
  const manifest = manifestSchema.parse(JSON.parse(source));
  if (!manifest.pages["/"] || !!manifest.spa.length !== !!manifest.shell)
    throw new Error("Invalid static root or SPA shell");
  function checked(name: string, expected: string) {
    const value = read(name);
    if (hash("sha256", value) !== expected) throw new Error("Modified static file: " + name);
    return value;
  }
  checked("sitemap.xml", manifest.sitemap);
  const documents = new Map<string, string>();
  for (const [path, checksum] of Object.entries(manifest.pages)) {
    if (inSpa(path, manifest.spa)) throw new Error("Static page conflicts with SPA: " + path);
    documents.set(path, checked(pageFile(path), checksum));
  }
  const redirects = new Map(Object.entries(manifest.redirects));
  for (const [path, { location }] of redirects)
    if (documents.has(path) || !documents.has(location) || inSpa(path, manifest.spa))
      throw new Error("Invalid static redirect: " + path);
  return { ...manifest, documents, redirects };
}
