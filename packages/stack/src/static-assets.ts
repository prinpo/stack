import { readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";

import { clientFiles } from "./client-files";

async function fingerprints(directory: string) {
  const path = join(directory, ".vite", "stack.json");
  try {
    if ((await realpath(path)) !== path) return new Set<string>();
    const manifest: Record<string, { file: string }> = JSON.parse(await readFile(path, "utf8"));
    return new Set(
      Object.values(manifest)
        .map((chunk) => chunk.file)
        .filter((name) => /-[\w-]{8}\.[\w]+$/.test(name)),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Set<string>();
    throw error;
  }
}

// A public file can be removed or replaced after the startup inventory.
async function assetInfo(file: string) {
  try {
    if ((await realpath(file)) !== file) return;
    const info = await stat(file);
    if (info.isFile()) return info;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "ELOOP") throw error;
  }
}

const suffixes = { br: ".br", gzip: ".gz", identity: "" };

function encodingFor(request: Request, br: boolean, gzip: boolean) {
  const weights = new Map<string, number>();
  for (const item of request.headers.get("accept-encoding")?.toLowerCase().split(",") ?? []) {
    const [coding, quality] = item.trim().split(/\s*;\s*q\s*=\s*/);
    const weight = quality === undefined ? 1 : Number(quality);
    weights.set(coding, weight >= 0 && weight <= 1 ? weight : 0);
  }
  const wildcard = weights.get("*");
  const identity = weights.get("identity") ?? (wildcard === 0 ? 0 : undefined);
  // Ranges address the source bytes unless identity was explicitly forbidden.
  if (request.headers.has("range") && identity !== 0) return "identity";
  const brotli = br ? (weights.get("br") ?? wildcard ?? 0) : 0;
  const gz = gzip ? (weights.get("gzip") ?? wildcard ?? 0) : 0;
  const best = Math.max(brotli, gz);
  if (best > 0 && best >= (identity ?? 0)) return brotli >= gz ? "br" : "gzip";
  return identity === 0 ? undefined : "identity";
}

function unchanged(headers: Headers, etag: string, modified: number) {
  const match = headers.get("if-none-match");
  if (match !== null)
    return match.split(",").some((value) => {
      const tag = value.trim();
      return tag === "*" || tag.replace(/^W\//, "") === etag.slice(2);
    });
  const since = headers.get("if-modified-since");
  return since !== null && modified <= Date.parse(since);
}

/** Ignore unsupported range units and multipart requests. */
function byteRange(headers: Headers, size: number, modified: number) {
  const range = headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/i);
  if (!range || !(range[1] || range[2])) return;
  const validator = headers.get("if-range");
  // Our size/mtime ETags are weak, so only a matching date can authorize If-Range.
  if (validator !== null && Date.parse(validator) !== modified) return;
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  return { start, end };
}

export async function staticAssets(root: string, documents: ReadonlySet<string> = new Set()) {
  const directory = await realpath(root);
  const immutable = await fingerprints(directory);
  const files = new Set<string>();
  for await (const name of clientFiles(directory)) files.add(name);
  if (!files.has("index.html")) throw new Error(`Missing regular file: ${directory}/index.html`);
  const html = await readFile(join(directory, "index.html"), "utf8");

  async function serve(request: Request, path: string) {
    let name = path.slice(1);
    if (!files.has(name)) name = name.replace(/\/$/, "") + "/index.html";
    if (!files.has(name) || name === "index.html" || documents.has(name)) return;
    if (/\.(?:br|gz)$/.test(name) && files.has(name.slice(0, -3))) return;
    const br = files.has(name + ".br");
    const gzip = files.has(name + ".gz");
    const encoding = encodingFor(request, br, gzip);
    const headers = new Headers();
    if (br || gzip || !encoding) headers.set("Vary", "Accept-Encoding");
    if (!encoding) return new Response(null, { status: 406, headers });
    const source = join(directory, name);
    const file = source + suffixes[encoding];
    const info = await assetInfo(file);
    if (!info) return;
    const { size, mtimeMs } = info;
    const modified = Math.floor(mtimeMs / 1000) * 1000;
    const etag = `W/"${size}-${mtimeMs}-${encoding}"`;
    headers.set(
      "Cache-Control",
      immutable.has(name) ? "public, max-age=31536000, immutable" : "no-cache",
    );
    headers.set("ETag", etag);
    headers.set("Last-Modified", new Date(modified).toUTCString());
    headers.set("Accept-Ranges", "bytes");
    if (encoding !== "identity") headers.set("Content-Encoding", encoding);
    if (unchanged(request.headers, etag, modified))
      return new Response(null, { status: 304, headers });

    const range = byteRange(request.headers, size, modified);
    if (range && range.start > range.end) {
      headers.set("Content-Range", `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    const body = Bun.file(file);
    headers.set("Content-Type", Bun.file(source).type || "application/octet-stream");
    headers.set("Content-Length", String(range ? range.end - range.start + 1 : size));
    if (range) headers.set("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
    return new Response(
      request.method === "HEAD" ? null : range ? body.slice(range.start, range.end + 1) : body,
      {
        status: range ? 206 : 200,
        headers,
      },
    );
  }
  return { html, serve };
}
