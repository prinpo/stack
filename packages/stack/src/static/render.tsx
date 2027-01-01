import {
  RouterServer,
  createRequestHandler,
  getSsrStatus,
  renderSsrHtmlResponse,
} from "@tanstack/react-router/ssr/server";
import { prerender } from "react-dom/static";

import { type StaticSite, createSiteRouter } from "../static";

export function render(site: StaticSite, path: string, routeId: string) {
  const request = new Request(new URL(path, site.origin), { signal: AbortSignal.timeout(30000) });
  return createRequestHandler({
    request,
    createRouter() {
      const router = createSiteRouter(site);
      // Router returns redirects before the render callback. Check the entire
      // route chain before loading so a redirect cannot freeze a search value.
      for (let route = router.routesById[routeId]; route; route = route.parentRoute) {
        const { loaderDeps, validateSearch, headers } = route.options;
        if (loaderDeps || validateSearch || headers)
          throw new Error("Static routes cannot depend on search or response headers");
      }
      return router;
    },
  })(async ({ router, responseHeaders }) => {
    const status = getSsrStatus(router);
    if (status !== 200)
      throw new Error("Router returned HTTP " + status, {
        cause: router.state.matches.find((match) => match.error)?.error,
      });
    const matches = router.state.matches;
    if (matches.at(-1)?.routeId !== routeId) throw new Error("Expected exact route " + routeId);
    for (const match of matches) {
      if (match.status !== "success")
        throw new Error("Incomplete route " + match.routeId, { cause: match.error });
    }
    if (matches.some((match) => match.ssr !== true && match.ssr !== undefined))
      throw new Error("Static routes require full SSR");
    return renderSsrHtmlResponse({
      router,
      responseHeaders,
      async render() {
        const errors: unknown[] = [];
        function onError(error: unknown) {
          errors.push(error);
        }
        const { prelude, postponed } = await prerender(
          // A single child preserves the #root useId tree during hydration.
          // React creates head for the hoisted route metadata.
          <html>
            <body>
              <RouterServer router={router} />
            </body>
          </html>,
          { signal: request.signal, onError, onBrowserBailout: onError },
        );
        const document = await new Response(prelude).text();
        if (errors.length) throw errors[0];
        if (postponed) throw new Error("Cannot prerender postponed content");
        return document;
      },
    });
  });
}
