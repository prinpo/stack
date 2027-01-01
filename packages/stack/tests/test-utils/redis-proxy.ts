import { once } from "node:events";
import { type Socket, createConnection, createServer } from "node:net";
import { connect as connectTls } from "node:tls";

import type { TestRedis } from "./redis";

import { redisUrl } from "../../src/jobs/redis-url";

/** Drop just this worker's connections without restarting or administering shared Redis. */
export async function redisProxy(connection: TestRedis["connection"]) {
  const target = redisUrl(connection);
  const unix = target.protocol === "redis+unix:";
  const host = target.hostname.replace(/^\[|\]$/g, "");
  const port = Number(target.port || 6379);
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    const upstream = unix
      ? createConnection(decodeURIComponent(target.pathname))
      : target.protocol === "rediss:"
        ? connectTls({ host, port, servername: host })
        : createConnection({ host, port });
    const close = () => {
      client.destroy();
      upstream.destroy();
      sockets.delete(client);
    };
    sockets.add(client);
    for (const socket of [client, upstream]) {
      socket.on("error", close);
      socket.on("close", close);
    }
    client.pipe(upstream).pipe(client);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing Redis proxy port");
  const url = new URL(`redis://127.0.0.1:${address.port}`);
  url.username = target.username;
  url.password = target.password;
  if (!unix) url.pathname = target.pathname;

  const interrupt = () => {
    for (const socket of sockets) socket.destroy();
  };
  return {
    connection: { url: url.toString() },
    interrupt,
    async close() {
      const closed = once(server, "close");
      server.close();
      interrupt();
      await closed;
    },
  };
}
