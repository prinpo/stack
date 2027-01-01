import { listenLoopback } from "@prinpo/stack/server";
import { randomBytes } from "node:crypto";

import { loadRegistry } from "../../jobs-registry";
import { dashboardApp } from "./app";
import { dashboardStore } from "./store";

const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy":
    "default-src 'none'; img-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

export async function startDashboard({
  profile,
  mode,
  port,
  path,
  remote,
  payloads,
  actions,
}: {
  profile: string;
  mode: string;
  port: number;
  path: string;
  remote: boolean;
  payloads: boolean;
  actions: boolean;
}) {
  const jobs = await loadRegistry(path, profile, mode);
  const store = dashboardStore(jobs, remote);
  const { database, transport } = store.target;
  const token = randomBytes(32).toString("hex");
  const app = dashboardApp(store, token, { profile, remote, payloads, actions }).headers(headers);
  const asset = (file: string) => Bun.file(new URL("../" + file, import.meta.url)).text();
  const assets = new Map([
    ["/", [await asset("index.html"), "text/html"]],
    ["/prinpo-light.svg", [await asset("prinpo-light.svg"), "image/svg+xml"]],
    ["/prinpo-dark.svg", [await asset("prinpo-dark.svg"), "image/svg+xml"]],
    ["/dashboard.css", [await asset("../../generated/dashboard.css"), "text/css"]],
    ["/dashboard.js", [await asset("../../generated/dashboard.js"), "text/javascript"]],
  ]);
  const server = listenLoopback({
    port,
    maxRequestBodySize: actions ? 256 * 1024 : 1024,
    fetch(request, server) {
      const url = new URL(request.url);
      const listener = server.url;
      const origin = request.headers.get("origin");
      const site = request.headers.get("sec-fetch-site");
      const reject = (status: number) => new Response(null, { status, headers });
      if (
        request.headers.get("host") !== listener.host ||
        (origin && origin !== listener.origin) ||
        (site && site !== "none" && site !== "same-origin")
      )
        return reject(403);
      if (request.method === "GET") {
        const file = assets.get(url.pathname);
        if (file)
          return new Response(file[0], {
            headers: { ...headers, "Content-Type": file[1] + "; charset=utf-8" },
          });
        if (url.pathname !== "/snapshot") return reject(404);
      } else {
        if (!actions || request.method !== "POST" || url.pathname !== "/actions")
          return reject(405);
        if (origin !== listener.origin) return reject(403);
      }
      return app.fetch(request);
    },
  });
  console.log(
    `${actions ? "Actions enabled" : "Read only"} · ${remote ? "Remote enabled" : "Local"} · ${transport} · DB ${database} · Payloads ${payloads ? "visible (sensitive)" : "hidden"}`,
  );
  console.log(`Private link (do not share)  ${server.url.href}#${token}`);
}
