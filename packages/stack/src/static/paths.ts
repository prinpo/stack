import type { AnyRouter } from "@tanstack/react-router";

import { z } from "zod";

import { inSpa, safePagePath, spaSchema } from "./manifest";

export const inventorySchema = z.strictObject({
  paths: z
    .array(z.strictObject({ to: z.string(), params: z.record(z.string(), z.string()) }))
    .default([]),
  exclude: z.array(z.string()).default([]),
  spa: spaSchema.default([]),
  alternates: z.array(z.record(z.string(), z.string())).default([]),
});

export function pagePaths(router: AnyRouter, inventory: z.infer<typeof inventorySchema>) {
  if (
    (router.options.basepath && router.options.basepath !== "/") ||
    router.options.rewrite ||
    router.options.trailingSlash === "always"
  )
    throw new Error(
      "Static generation requires root-relative routes without rewrites or trailing slashes",
    );
  const routes = router.routesByPath;
  const paths = new Map<string, string>();
  const names = new Set<string>();
  function add(path: string, to: string) {
    if (!safePagePath(path)) throw new Error("Unsafe static page path: " + path);
    if (names.has(path.toLowerCase())) throw new Error("Duplicate static page: " + path);
    if (inSpa(path, inventory.spa)) throw new Error("Static page conflicts with SPA: " + path);
    names.add(path.toLowerCase());
    paths.set(path, routes[to].id);
  }
  for (const path of inventory.exclude)
    if (!Object.hasOwn(routes, path)) throw new Error("Unknown excluded route: " + path);
  for (const to of Object.keys(routes)) {
    if (to.includes("$") || inventory.exclude.includes(to) || inSpa(to, inventory.spa)) continue;
    add(to, to);
  }
  for (const { to, params } of inventory.paths) {
    if (!Object.hasOwn(routes, to) || !to.includes("$") || inventory.exclude.includes(to))
      throw new Error("Expected an included parameterized route: " + to);
    for (const [key, value] of Object.entries(params))
      if (!value || (key !== "_splat" && value.includes("/")) || !safePagePath("/param/" + value))
        throw new Error("Unsafe static parameter for " + to + ": " + key);
    const location = router.buildLocation({ to, params });
    if (location.href !== location.pathname || location.publicHref !== location.pathname)
      throw new Error("Static routes cannot depend on search, hash or rewrites: " + to);
    const match = router.matchRoutes(location).at(-1);
    if (
      !match ||
      match.routeId !== routes[to].id ||
      Object.keys(match.params).some((key) => key !== "*" && !Object.hasOwn(params, key)) ||
      Object.keys(params).some((key) => match.params[key] !== params[key])
    )
      throw new Error("Static parameters did not resolve to " + to + ": " + location.pathname);
    add(location.pathname, to);
  }
  if (!paths.has("/")) throw new Error("Static sites require a generated / route");
  return [...paths.keys()].sort().map((path) => ({ path, routeId: paths.get(path)! }));
}
