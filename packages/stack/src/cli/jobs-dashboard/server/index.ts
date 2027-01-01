import { listenLoopback } from "@prinpo/stack/server";
import { randomBytes } from "node:crypto";

import { cliApp } from "../../../generated/dashboard/app";
import { headers, loadAssets } from "../../../generated/dashboard/assets";
import { loadRegistry } from "../../jobs-registry";
import { changeJob } from "./actions";
import { dashboardStore } from "./store";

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
  const app = cliApp(store, token, { profile, remote, payloads, actions }, (body) =>
    changeJob(store, payloads, body),
  ).headers(headers);
  const assets = await loadAssets(import.meta.dir + "/../../../generated/dashboard");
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
