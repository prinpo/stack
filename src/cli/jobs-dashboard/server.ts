import { randomBytes } from "node:crypto";

import { changeJob } from "./actions";
import { inspect, selection } from "./inspect";
import { describeQueues, loadRegistry, redisTarget } from "./registry";

const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy":
    "default-src 'none'; img-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

function listen(options: Bun.Serve.Options<undefined> & { port: number }) {
  for (let port = options.port; ; port++) {
    try {
      return Bun.serve({ ...options, port });
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EADDRINUSE")) throw error;
      if (port === 0 || port === 65535) throw error;
    }
  }
}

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
  const registry = describeQueues(jobs.queues);
  const target = redisTarget(jobs.connection, remote, process.env.STACK_JOBS_DASHBOARD_REDIS_URL);
  const { database, transport, redisUri } = target;
  const token = randomBytes(32).toString("hex");
  const asset = (file: string) => Bun.file(new URL(file, import.meta.url)).text();
  const assets = new Map([
    ["/", [await asset("index.html"), "text/html"]],
    ["/prinpo-light.svg", [await asset("prinpo-light.svg"), "image/svg+xml"]],
    ["/prinpo-dark.svg", [await asset("prinpo-dark.svg"), "image/svg+xml"]],
    ["/dashboard.css", [await asset("../../generated/dashboard.css"), "text/css"]],
    ["/dashboard.js", [await asset("../../generated/dashboard.js"), "text/javascript"]],
  ]);
  let requests = 0;
  let writing = false;
  const server = listen({
    hostname: "127.0.0.1",
    reusePort: false,
    port,
    development: false,
    maxRequestBodySize: actions ? 256 * 1024 : 1024,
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
      if (actions && request.method === "POST" && url.pathname === "/actions") {
        if (origin !== "http://" + host) return reject(403);
        if (request.headers.get("authorization") !== "Bearer " + token) return reject(401);
        if (request.headers.get("content-type") !== "application/json") return reject(415);
        if (writing) return reject(429);
        writing = true;
        try {
          const body = await request.json().catch(() => null);
          const result = await changeJob(
            target,
            registry,
            jobs.queues,
            jobs.prefix ?? "bull",
            payloads,
            body,
          );
          return typeof result === "number" ? reject(result) : Response.json(result, { headers });
        } catch {
          return reject(503);
        } finally {
          writing = false;
        }
      }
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
          { ...data, profile, remote, payloads, actions, database, transport, redisUri },
          { headers },
        );
      } catch {
        return reject(503);
      } finally {
        requests--;
      }
    },
  });
  if (port !== 0 && server.port !== port)
    console.log(`Port ${port} is in use. Using port ${server.port} instead.`);
  console.log(
    `${actions ? "Actions enabled" : "Read only"} · ${remote ? "Remote enabled" : "Local"} · ${transport} · DB ${database} · Payloads ${payloads ? "visible (sensitive)" : "hidden"}`,
  );
  console.log(`Private link (do not share)  ${server.url.href}#${token}`);
}
