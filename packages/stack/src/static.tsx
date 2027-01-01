import { type AnyRouter, type ResolveParams, useLocation } from "@tanstack/react-router";
import { RouterClient } from "@tanstack/react-router/ssr/client";
import { hydrateRoot } from "react-dom/client";

import { createRootAndRender } from "./react";

export interface StaticSite<Router extends AnyRouter = AnyRouter> {
  origin: string;
  getRouter: () => Router;
}

export function defineStaticSite<Router extends AnyRouter>(site: StaticSite<Router>) {
  return site;
}

type RoutePath<Site extends StaticSite> = keyof ReturnType<Site["getRouter"]>["routesByPath"] &
  string;

export type StaticPath<Site extends StaticSite> = {
  [Path in RoutePath<Site>]: Path extends `${string}$${string}`
    ? { to: Path; params: ResolveParams<Path> }
    : never;
}[RoutePath<Site>];

/** Optional build-only inventory in src/prerender.ts. */
export interface StaticPages<Site extends StaticSite> {
  paths?: readonly StaticPath<Site>[];
  exclude?: readonly RoutePath<Site>[];
  /** Explicit SPA namespaces. Everything else must resolve to a file or a generated page. */
  spa?: readonly string[];
  /** Groups of paths in createLocalizedSitemap format. */
  alternates?: readonly Readonly<Record<string, string>>[];
}

export function pageHead({
  title,
  description,
  image,
}: {
  title: string;
  description: string;
  /** Absolute public URL. */
  image?: string;
}) {
  if (image && !["https:", "http:"].includes(new URL(image).protocol))
    throw new Error("Expected an absolute HTTP social image URL");
  return {
    meta: [
      { title },
      { name: "description", content: description },
      { property: "og:title", content: title },
      { property: "og:description", content: description },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: image ? "summary_large_image" : "summary" },
      ...(image ? [{ property: "og:image", content: image }] : []),
    ],
  };
}

/** Run the same factory and canonical link component for every render and navigation. */
export function createSiteRouter(site: StaticSite) {
  const router = site.getRouter();
  const Inner = router.options.InnerWrap;
  router.update({
    InnerWrap({ children }) {
      const path = useLocation({ select: (location) => location.pathname });
      const url = new URL(site.origin);
      url.pathname = path;
      const canonical = url.href;
      return (
        <>
          <link rel="canonical" href={canonical} />
          <meta property="og:url" content={canonical} />
          {Inner ? <Inner>{children}</Inner> : children}
        </>
      );
    },
  });
  return router;
}

export function mountStaticSite(site: StaticSite) {
  const router = createSiteRouter(site);
  const root = document.getElementById("root");
  if (root?.hasAttribute("data-stack-page")) hydrateRoot(root, <RouterClient router={router} />);
  else createRootAndRender(router);
}
