import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { compile, highlightExample, readSources, release } from "./content";
import { steps } from "./demo";

const root = fileURLToPath(new URL("../src/", import.meta.url));
export function generate() {
  const input = readSources(process.env.SITE_EDITION);
  const { sources, stable } = input;
  const origin = process.env.SITE_ORIGIN ?? "";
  const { articles, guides, search, edition, llms } = compile(input, origin);
  const output = new Set<string>();
  const write = (file: string, data: string) => {
    const target = join(root, file);
    output.add(target);
    if (existsSync(target) && readFileSync(target, "utf8") === data) return;
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
  };
  for (const [file, text] of sources) write("public/docs/" + file, text);
  write("public/llms.txt", llms);
  write(
    "public/robots.txt",
    stable
      ? `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`
      : "User-agent: *\nAllow: /\n",
  );
  write(
    ".content/demo.json",
    JSON.stringify(steps.map((step) => ({ ...step, code: highlightExample(step.code) }))),
  );
  write(".content/search.json", JSON.stringify(search));
  write(
    ".content/catalog.json",
    JSON.stringify({ guides, edition, stable, origin, version: release.version }),
  );
  // Literal imports give both Bun and Vite a separately loadable module per article.
  const loaders = [];
  for (const [path, article] of articles) {
    const file = path.slice(1) + ".json";
    write(".content/" + file, JSON.stringify(article));
    loaders.push(`${JSON.stringify(path)}: () => import("./${file}").then(m=>m.default)`);
  }
  write(".content/articles.js", `export default {\n${loaders.join(",\n")}\n};\n`);
  for (const directory of [".content", "public/docs"]) {
    for (const entry of readdirSync(join(root, directory), {
      recursive: true,
      withFileTypes: true,
    })) {
      const path = join(entry.parentPath, entry.name);
      if (entry.isFile() && !output.has(path)) unlinkSync(path);
    }
  }
}
if (import.meta.main) generate();
