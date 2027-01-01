import { createRouter } from "@prinpo/stack/react";
import { defineStaticSite } from "@prinpo/stack/static";

import catalog from "./.content/catalog.json";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  return createRouter({
    routeTree,
    scrollRestoration: true,
    defaultPreload: "intent",
    trailingSlash: "never",
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
export default defineStaticSite({ getRouter, origin: catalog.origin || "http://localhost:5194" });
