import type { RedisOptions } from "bullmq";

export function redisUrl(options: RedisOptions) {
  const host = options.host ?? "127.0.0.1";
  const hostname = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  const url = new URL(options.url ?? `redis://${hostname}:${options.port ?? 6379}`);
  if (options.username !== undefined) url.username = options.username;
  if (options.password !== undefined) url.password = options.password;
  if (options.db !== undefined) url.pathname = String(options.db);
  if (options.tls) url.protocol = "rediss:";
  return url;
}
