import { randomBytes } from "node:crypto";

import { inspect, selection } from "./inspect";
import { describeQueues, loadRegistry, redisTarget } from "./registry";

const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

export async function startDashboard({
  profile,
  port,
  path,
  remote,
  payloads,
}: {
  profile: string;
  port: number;
  path: string;
  remote: boolean;
  payloads: boolean;
}) {
  const jobs = await loadRegistry(path, profile, remote);
  const registry = describeQueues(jobs.queues);
  const target = redisTarget(jobs.connection, remote, process.env.STACK_JOBS_DASHBOARD_REDIS_URL);
  const { database, transport } = target;
  const token = randomBytes(32).toString("hex");
  const asset = (file: string) => Bun.file(new URL(file, import.meta.url)).text();
  const assets = new Map([
    ["/", [await asset("index.html"), "text/html"]],
    ["/dashboard.css", [await asset("dashboard.css"), "text/css"]],
    [
      "/dashboard.js",
      [
        new Bun.Transpiler({ loader: "ts", target: "browser" }).transformSync(
          await asset("dashboard.ts"),
        ),
        "text/javascript",
      ],
    ],
  ]);
  let requests = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    development: false,
    maxRequestBodySize: 1024,
    async fetch(request, server) {
      const url = new URL(request.url);
      const host = "127.0.0.1:" + server.port;
      const origin = request.headers.get("origin");
      const site = request.headers.get("sec-fetch-site");
      const reject = (status: number) => new Response(null, { status, headers });
      if (
        request.headers.get("host") !== host ||
        (origin && origin !== "http://" + host) ||
        (site && site !== "none" && site !== "same-origin")
      )
        return reject(403);
      if (request.method !== "GET") return reject(405);
      const file = assets.get(url.pathname);
      if (file)
        return new Response(file[0], {
          headers: { ...headers, "Content-Type": file[1] + "; charset=utf-8" },
        });
      if (url.pathname !== "/snapshot") return reject(404);
      if (request.headers.get("authorization") !== "Bearer " + token) return reject(401);
      const query = selection(url.searchParams, registry);
      if (!query) return reject(400);
      if (requests >= 3) return reject(429);
      requests++;
      try {
        const data = await inspect(target, registry, jobs.prefix ?? "bull", payloads, query);
        return Response.json(
          { ...data, profile, remote, payloads, database, transport },
          { headers },
        );
      } catch {
        return reject(503);
      } finally {
        requests--;
      }
    },
  });
  console.log(
    `Read only · ${remote ? "Remote enabled" : "Local"} · ${transport} · DB ${database} · Payloads ${payloads ? "visible (sensitive)" : "hidden"}`,
  );
  console.log(`Private link (do not share)  ${server.url.href}#${token}`);
}
