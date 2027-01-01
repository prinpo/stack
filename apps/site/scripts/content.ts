import type { Element, RootContent } from "hast";

import GithubSlugger from "github-slugger";
import { toString } from "hast-util-to-string";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import { common, createLowlight } from "lowlight";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix, sep } from "node:path";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { parse } from "yaml";

import type { Article, Guide, Node, SearchItem, Section } from "../src/lib/model";

// Snapshot of docs/consumer in the published @prinpo/stack package.
export const release = {
  version: "0.2.0",
  sha256: "2b8eb7266b85ba5652f162457a6a881f3ac695a3c681e89f83935ad695480c19",
};
export function readSources(edition = "preview") {
  if (edition !== "preview" && edition !== "stable")
    throw new Error("SITE_EDITION must be preview or stable");
  const stable = edition === "stable";
  // The stable install must never fall back to the workspace package or shadow its CLI.
  const manifest = stable
    ? join(import.meta.dirname, "../release/node_modules/@prinpo/stack/package.json")
    : createRequire(import.meta.url).resolve("@prinpo/stack/package.json");
  if (stable && !existsSync(manifest))
    throw new Error("Run bun install --frozen-lockfile in apps/site/release for stable docs");
  const docs = join(dirname(manifest), "docs/consumer");
  const version: string = JSON.parse(readFileSync(manifest, "utf8")).version;
  const sources = new Map(
    readdirSync(docs, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".md"))
      .map((file) => file.split(sep).join("/"))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map((file) => [file, readFileSync(join(docs, file), "utf8")]),
  );
  return { sources, version, stable };
}
export function digest(sources: Map<string, string>) {
  return createHash("sha256")
    .update(JSON.stringify([...sources]))
    .digest("hex");
}

// Short navigation labels. Titles, descriptions, related guides and body stay in the package.
function navigation(files: string[]) {
  const upgrades = files
    .filter((file) => /^upgrades\/\d+\.\d+\.\d+\.md$/.test(file))
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  return {
    "Get started": {
      "": "Overview",
      cli: "CLI",
      capabilities: "Capabilities",
      "application-patterns": "App structure",
      monorepo: "Workspaces",
      development: "Development",
    },
    Build: {
      frontend: "Frontend",
      ...(files.includes("static-pages.md") ? { "static-pages": "Static pages and SEO" } : {}),
      backend: "Backend",
      "eden-query": "Eden Query",
      forms: "Forms",
      env: "Environment",
      database: "Database",
      auth: "Authentication",
      email: "Email",
      jobs: "Background jobs",
      "jobs-dashboard": "Jobs dashboard",
      logger: "Logging",
      i18n: "Localization",
    },
    Ship: { readiness: "Readiness", production: "Production", containers: "Docker" },
    Upgrade: {
      upgrades: "Upgrade checklist",
      "migration-0-1-2": "From 0.1.2",
      ...Object.fromEntries(
        upgrades.map((file) => [guidePath(file).slice(6), "To " + posix.basename(file, ".md")]),
      ),
    },
  };
}
export function guidePath(file: string) {
  // Keep reader paths extensionless even in development. Preserve the original Markdown names.
  const slug = file
    .replace(/(?:^|\/)README\.md$/, "")
    .replace(/\.md$/, "")
    .replaceAll(".", "-");
  return slug ? "/docs/" + slug : "/docs";
}

const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkRehype);
const highlighter = createLowlight({ ...common, dockerfile });
highlighter.registerAlias({ typescript: ["tsx", "ts"], ini: ["toml", "dotenv"], bash: ["sh"] });

function parseGuide(file: string, source: string) {
  const front = /^---\n([\s\S]+?)\n---\n/.exec(source);
  if (!front) throw new Error(`Missing metadata in ${file}`);
  const meta = parse(front[1]) as Pick<Guide, "title" | "description" | "related" | "topics">;
  if (!meta.title || !meta.description || !meta.related?.links?.length || !meta.topics?.length)
    throw new Error(`Invalid metadata in ${file}`);
  const tree = markdown.runSync(markdown.parse(source.slice(front[0].length)));
  const slugger = new GithubSlugger();
  const headings: Section[] = [];
  for (const node of tree.children) {
    if (node.type !== "element" || !/^h[1-6]$/.test(node.tagName)) continue;
    const title = toString(node);
    const id = slugger.slug(title);
    if (!id) throw new Error(`Empty heading ID in ${file}`);
    node.properties.id = id;
    headings.push({ id, title, depth: Number(node.tagName[1]) });
  }
  if (headings[0]?.depth !== 1 || headings.slice(1).some((h) => h.depth === 1))
    throw new Error(`Expected one title in ${file}`);
  return { meta, tree, headings, path: guidePath(file) };
}

function highlight(node: Element, language: string) {
  const text = toString(node);
  if (language === "text") return node.children;
  if (!highlighter.registered(language))
    throw new Error(`Missing syntax highlighter for ${language}`);
  return highlighter.highlight(language, text).children;
}

// Map the parser's safe tree to a small React data format. Never copy raw HTML or arbitrary attributes.
function convert(node: RootContent, resolve: (href: string) => string): Node {
  if (node.type === "text") return node.value;
  if (node.type !== "element") throw new Error(`Unexpected Markdown node ${node.type}`);
  const { tagName: tag, properties } = node;
  const className = Array.isArray(properties.className)
    ? properties.className.join(" ")
    : undefined;
  const language = tag === "code" && className?.match(/^language-(.+)$/)?.[1];
  const children = language ? highlight(node, language) : node.children;
  return {
    tag,
    className,
    id: typeof properties.id === "string" ? properties.id : undefined,
    href: tag === "a" ? resolve(String(properties.href)) : undefined,
    start: typeof properties.start === "number" ? properties.start : undefined,
    children: children
      .filter(
        (child) =>
          !(
            ["table", "thead", "tbody", "tr"].includes(tag) &&
            child.type === "text" &&
            !child.value.trim()
          ),
      )
      .map((child) => convert(child, resolve)),
  };
}

export function highlightExample(code: string) {
  return highlighter
    .highlight("typescript", code)
    .children.map((node) => convert(node, (href) => href));
}

export function compile({ sources, version, stable }: ReturnType<typeof readSources>, origin = "") {
  if (stable && (version !== release.version || digest(sources) !== release.sha256))
    throw new Error("Stable documentation must match the pinned release");
  if (stable && !origin) throw new Error("SITE_ORIGIN is required for stable documentation");
  if (origin && (!/^https?:\/\//.test(origin) || URL.parse(origin)?.origin !== origin))
    throw new Error("SITE_ORIGIN must be an HTTP(S) origin without a trailing slash");
  const pages = new Map([...sources].map(([file, text]) => [file, parseGuide(file, text)]));
  const byPath = new Map([...pages].map(([file, page]) => [page.path, file]));
  if (byPath.size !== pages.size) throw new Error("Duplicate guide paths");
  const guides: Guide[] = [];
  const search: SearchItem[] = [];
  const articles = new Map<string, Article>();
  for (const [group, items] of Object.entries(navigation([...pages.keys()]))) {
    for (const [slug, label] of Object.entries(items)) {
      const path = slug ? "/docs/" + slug : "/docs";
      const file = byPath.get(path);
      const page = file && pages.get(file);
      if (!file || !page) throw new Error(`Missing guide ${path}`);
      const { tree, meta, headings } = page;
      const resolve = (href: string) => {
        if (/^https?:\/\//i.test(href)) return new URL(href).href;
        const [target, ...fragments] = href.split("#");
        const destination = target
          ? pages.get(posix.join(posix.dirname(file), decodeURIComponent(target)))
          : page;
        const hash = decodeURIComponent(fragments.join("#"));
        if (
          !destination ||
          target.startsWith("/") ||
          (fragments.length && !destination.headings.some((h) => h.id === hash))
        )
          throw new Error(`Broken link in ${file}: ${href}`);
        return destination.path + (hash ? "#" + hash : "");
      };
      const { title, description, topics, related } = meta;
      guides.push({
        path,
        raw: "/docs/" + file,
        label,
        group,
        title,
        description,
        topics,
        related: { title: related.title, links: related.links.map(resolve) },
      });
      let current: SearchItem = {
        path,
        label,
        heading: title,
        text: [description, ...topics].join(" "),
      };
      search.push(current);
      for (const child of tree.children) {
        if (child.type === "element" && /^h[2-6]$/.test(child.tagName)) {
          current = {
            path: path + "#" + String(child.properties.id),
            label,
            heading: toString(child),
            text: "",
          };
          search.push(current);
        } else current.text += " " + toString(child);
      }
      articles.set(path, { headings, body: tree.children.map((node) => convert(node, resolve)) });
    }
  }
  if (articles.size !== pages.size)
    throw new Error(
      `Unlisted guides: ${[...byPath.keys()].filter((p) => !articles.has(p)).join(", ")}`,
    );
  const edition = stable ? "v" + version : "Working preview · " + version;
  const llms = [
    `# Stack (${edition})`,
    "",
    "> Stack composes Bun, React, TanStack Router, Elysia and background jobs. Use the guides for the installed package version.",
    "",
    "## Guides",
    "",
    ...guides.map((g) => `- [${g.title}](${origin}${g.raw}): ${g.description}`),
    "",
  ].join("\n");
  return { guides, articles, search, edition, llms };
}
