import { type DefaultTreeAdapterTypes, parse, serialize } from "parse5";

type Parent = DefaultTreeAdapterTypes.ParentNode;

function child(parent: Parent, tag: string) {
  const node = parent.childNodes.find((node) => "tagName" in node && node.tagName === tag);
  if (!node || !("tagName" in node)) throw new Error("Missing rendered " + tag);
  return node;
}

/** Preserve Vite's exact shell. React hoists route metadata from #root into head. */
export function pageDocument(shell: string, rendered: string, canonical: string) {
  const html = child(parse(rendered), "html");
  const head = child(html, "head");
  const body = child(html, "body");
  const meta = serialize(head);
  const content = serialize(body);
  let title = 0,
    description = 0,
    canonicalLinks = 0,
    roots = 0,
    heads = 0,
    modules = 0,
    scripts = 0;
  let meaningful = false;
  const result = new HTMLRewriter()
    .on("head", {
      element(node) {
        heads++;
        node.append(meta, { html: true });
      },
    })
    .on("div#root", {
      element(node) {
        roots++;
        node.setAttribute("data-stack-page", "");
        node.setInnerContent(content, { html: true });
      },
    })
    .on("script[type=module][src]", {
      element(node) {
        const src = node.getAttribute("src");
        if (src?.startsWith("/") && !src.startsWith("//")) modules++;
      },
    })
    .transform(shell);
  new HTMLRewriter()
    .on("head title", {
      element() {
        title++;
      },
    })
    .on('head meta[name="description"]', {
      element(node) {
        if (node.getAttribute("content")?.trim()) description++;
      },
    })
    .on('head link[rel="canonical"]', {
      element(node) {
        if (node.getAttribute("href") !== canonical) throw new Error("Unexpected canonical URL");
        canonicalLinks++;
      },
    })
    .on("#root script:not([src])", {
      element() {
        scripts++;
      },
    })
    .on("#root *:not(script):not(style):not(template)", {
      element() {
        meaningful = true;
      },
    })
    .transform(result);
  if (heads !== 1 || roots !== 1 || !modules)
    throw new Error(
      "Expected one head, div#root and a root-relative Vite module in src/index.html",
    );
  if (
    title !== 1 ||
    !child(head, "title").childNodes.some((node) => "value" in node && node.value.trim()) ||
    description !== 1 ||
    canonicalLinks !== 1
  )
    throw new Error(
      "Expected a unique route title, description and canonical URL. Check HeadContent and remove duplicate shell tags.",
    );
  if (!scripts || !meaningful) throw new Error("Expected rendered page content and Router Scripts");
  return result;
}
