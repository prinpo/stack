import { once } from "node:events";
import { createServer } from "node:net";

export async function listenOnTestPort(server: ReturnType<typeof createServer>) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No fixture port");
  return address.port;
}

export async function freePort() {
  await using server = createServer();
  return await listenOnTestPort(server);
}
