import type { Socket } from "node:net";

import { once } from "node:events";
import { createServer } from "node:net";

export async function inbox() {
  const commands: string[] = [];
  const data: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    socket.setEncoding("utf8");
    socket.write("220 localhost ESMTP\r\n");
    let body = false;
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk;
      while (buffer.includes("\r\n")) {
        const offset = buffer.indexOf("\r\n");
        const line = buffer.slice(0, offset);
        buffer = buffer.slice(offset + 2);
        if (body && line !== ".") {
          data.push(line);
          continue;
        }
        commands.push(line);
        if (line.startsWith("EHLO")) socket.write("250-localhost\r\n250 AUTH PLAIN\r\n");
        else if (line.startsWith("AUTH PLAIN ")) socket.write("235 OK\r\n");
        else if (line === "STARTTLS") socket.write("502 unavailable\r\n");
        else if (line === "RCPT TO:<reject@example.test>") socket.write("550 private failure\r\n");
        else if (line === "RCPT TO:<slow@example.test>") continue;
        else if (line === "DATA") {
          body = true;
          socket.write("354 go ahead\r\n");
        } else {
          body = false;
          socket.write("250 OK\r\n");
        }
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const info = server.address();
  if (!info || typeof info === "string") throw new Error("Missing SMTP port");
  return {
    commands,
    data,
    options: { host: "127.0.0.1", port: info.port, requireTLS: false },
    sockets,
    async close() {
      for (const socket of sockets) socket.destroy();
      server.close();
      await once(server, "close");
    },
  };
}
