import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

import { clientFiles } from "../client-files";

const brotli = promisify(brotliCompress);
const compressGzip = promisify(gzip);

/** Process one file at a time to bound memory. Never precompress the startup HTML. */
export async function compressClient(directory: string) {
  for await (const name of clientFiles(directory)) {
    if (!/\.(?:[cm]?js|css|json|map|svg|txt|xml|webmanifest|wasm)$/i.test(name)) continue;
    const path = join(directory, name);
    const input = await readFile(path);
    const [br, gz] = await Promise.all([
      brotli(input, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }),
      compressGzip(input, { level: 6 }),
    ]);
    if (br.length < input.length) await writeFile(path + ".br", br, { flag: "wx" });
    if (gz.length < input.length) await writeFile(path + ".gz", gz, { flag: "wx" });
  }
}
