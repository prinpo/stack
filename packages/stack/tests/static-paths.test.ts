import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { expect, test } from "vite-plus/test";

import { type StaticPages, defineStaticSite } from "../src/static";
import { safePagePath } from "../src/static/manifest";
import { inventorySchema, pagePaths } from "../src/static/paths";

function getRouter() {
  const root = createRootRoute();
  const home = createRoute({ getParentRoute: () => root, path: "/" });
  const docs = createRoute({ getParentRoute: () => root, path: "docs/$" });
  const post = createRoute({ getParentRoute: () => root, path: "posts/$slug" });
  const info = createRoute({ getParentRoute: () => root, path: "posts/info" });
  const privateRoute = createRoute({ getParentRoute: () => root, path: "private" });
  const app = createRoute({ getParentRoute: () => root, path: "app" });
  return createRouter({
    routeTree: root.addChildren([home, docs, post, info, privateRoute, app]),
    history: createMemoryHistory(),
  });
}

const site = defineStaticSite({ origin: "https://site.test", getRouter });
const options = {
  exclude: ["/private"],
  spa: ["/app"],
  paths: [
    { to: "/posts/$slug", params: { slug: "one" } },
    { to: "/docs/$", params: { _splat: "upgrades/0.2.0" } },
  ],
} satisfies StaticPages<typeof site>;

test("derive ordinary pages and type-check concrete links against the route tree", () => {
  expect(pagePaths(getRouter(), inventorySchema.parse(options)).map(({ path }) => path)).toEqual([
    "/",
    "/docs/upgrades/0.2.0",
    "/posts/info",
    "/posts/one",
  ]);
  const invalid: StaticPages<typeof site> = {
    paths: [
      // @ts-expect-error unknown template
      { to: "/missing/$slug", params: { slug: "one" } },
      // @ts-expect-error wrong parameter
      { to: "/posts/$slug", params: { id: "one" } },
      // @ts-expect-error static paths are discovered
      { to: "/posts/info", params: {} },
    ],
  };
  expect(invalid.paths).toHaveLength(3);
});

test.each([
  "",
  "//evil",
  "/api",
  "/api/foo",
  "/assets/main.js",
  "/sitemap.xml",
  "/a/",
  "/a//b",
  "/a?x",
  "/a#x",
  "/x\\y",
  "/a/../b",
  "/%2e%2e",
  "/a%2fb",
  "/a/./b",
  "/a/.env",
  "/.vite/info",
  "/index.html",
  "/about/index.html",
  "/about.br",
  "/a/NUL.txt",
  "/path.",
  "/a\0b",
])("reject non-canonical or reserved path %j", (path) => {
  expect(safePagePath(path)).toBe(false);
});

test.each([
  { paths: [{ to: "/posts/$slug", params: {} }] },
  { paths: [{ to: "/docs/$", params: {} }] },
  { exclude: ["/"] },
  { exclude: ["/missing"] },
  { spa: ["/"] },
  { spa: ["/docs"], paths: options.paths },
  { paths: [{ to: "/posts/$slug", params: { slug: "info" } }] },
  { paths: [{ to: "/posts/$slug", params: { slug: "two/parts" } }] },
  { paths: [{ to: "/docs/$", params: { _splat: "../../file" } }] },
  { paths: [{ to: "/docs/$", params: { _splat: "a%2Fb" } }] },
  { paths: [{ to: "/posts/$other", params: { other: "none" } }] },
  { paths: [...options.paths, options.paths[0]] },
  { paths: [...options.paths, { to: "/posts/$slug", params: { slug: "ONE" } }] },
  { paths: [{ to: "/posts/$slug", params: { slug: "one", extra: "two" } }] },
])("reject unsafe, excluded or colliding inventory %#", (input) => {
  expect(() => pagePaths(getRouter(), inventorySchema.parse(input))).toThrow();
});
