import { HeadContent, Link, Outlet, Scripts, createRootRoute } from "@prinpo/stack/react";

import { Footer, Header } from "../components/layout";
export const Route = createRootRoute({
  component: Layout,
  notFoundComponent: () => (
    <main id="main" className="mx-auto max-w-xl px-6 py-24">
      <h1>Page not found</h1>
      <Link to="/docs">Browse the Stack documentation</Link>
    </main>
  ),
});
function Layout() {
  return (
    <>
      <HeadContent />
      <a className="skip" href="#main">
        Skip to content
      </a>
      <Header />
      <Outlet />
      <Footer />
      <Scripts />
    </>
  );
}
