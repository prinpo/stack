#!/usr/bin/env -S bun --no-env-file
import { configuration } from "./config";
import { serviceApp } from "./shared/app";
import { headers, loadAssets } from "./shared/assets";
import { readRedis } from "./shared/store";

async function start() {
  const { hostname, port, origin, store, remote } = await configuration(process.env);
  const app = serviceApp(store, remote).headers(headers);
  const assets = await loadAssets(import.meta.dir);
  const respond = (status: number) => new Response(null, { status, headers });
  // Probes share one in-flight read outside the snapshot concurrency budget.
  const key = store.prefix + ":" + store.registry[0].name + ":wait";
  let readiness: Promise<boolean> | undefined;
  const server = Bun.serve({
    hostname,
    port,
    development: false,
    maxRequestBodySize: 1024,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const site = request.headers.get("sec-fetch-site");
      // A protected dashboard can be opened from another site or a proxy sign-in.
      const navigation =
        path === "/" &&
        request.method === "GET" &&
        request.headers.get("sec-fetch-mode") === "navigate" &&
        request.headers.get("sec-fetch-dest") === "document";
      const source = request.headers.get("origin");
      if (
        request.headers.get("host") !== origin.host ||
        (source !== null && source !== origin.origin) ||
        (!navigation && site !== null && site !== "none" && site !== "same-origin")
      )
        return respond(403);
      if (request.method !== "GET") return respond(405);
      const file = assets.get(path);
      if (file)
        return new Response(file[0], {
          headers: { ...headers, "Content-Type": file[1] + "; charset=utf-8" },
        });
      if (path === "/snapshot") return app.fetch(request);
      if (path === "/ready") {
        readiness ??= readRedis(store, (client) =>
          client.send("EVAL_RO", ['return redis.call("LLEN", KEYS[1])', "1", key]),
        )
          .then(
            () => true,
            () => false,
          )
          .finally(() => {
            readiness = undefined;
          });
        return respond((await readiness) ? 204 : 503);
      }
      return respond(404);
    },
    error: () => respond(503),
  });
  const stop = async () => {
    const timer = setTimeout(() => void server.stop(true), 6000);
    try {
      await server.stop(false);
    } finally {
      clearTimeout(timer);
    }
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  console.log("Workers dashboard · read only · " + origin.origin);
}

if (process.argv[2] === "--version") console.log(process.env.WORKERS_VERSION);
else if (process.argv[2] === "--help")
  console.log(
    "Set WORKERS_QUEUES and WORKERS_REDIS_URL or WORKERS_REDIS_URL_FILE. See README for private deployment.",
  );
else if (process.argv.length > 2) {
  console.error("Unknown option. See --help.");
  process.exitCode = 1;
} else {
  try {
    await start();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Cannot start dashboard.");
    process.exitCode = 1;
  }
}
