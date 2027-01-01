import { notFound } from "@prinpo/stack/react";
import { pageHead } from "@prinpo/stack/static";

import type { Guide } from "./model";

import loaders from "../.content/articles.js";
import catalog from "../.content/catalog.json";

export const { edition, stable, origin, version } = catalog;
export const guides: Guide[] = catalog.guides;
export const repository = "https://github.com/prinpo/stack";
export const notes = repository + "/releases/tag/v" + version;
export const init = "bunx @prinpo/stack init --fullstack";

export async function loadGuide(path: string) {
  const guide = guides.find((item) => item.path === path);
  if (!guide) throw notFound();
  return { guide, article: await loaders[path]() };
}

export function head(title: string, description: string, raw?: string) {
  const { meta } = pageHead({ title, description });
  return {
    meta: [...meta, ...(!stable ? [{ name: "robots", content: "noindex" }] : [])],
    links: raw ? [{ rel: "alternate", type: "text/markdown", href: raw }] : [],
  };
}

export function guideHead(guide?: Guide) {
  if (!guide)
    return { meta: [{ title: "Page not found · Stack" }, { name: "robots", content: "noindex" }] };
  return head(guide.title + " · Stack", guide.description, guide.raw);
}
export function guideLocation(path: string) {
  return path === "/docs"
    ? ({ to: "/docs" } as const)
    : ({ to: "/docs/$", params: { _splat: path.slice(6) } } as const);
}
