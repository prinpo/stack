import { hostname } from "node:os";

// BullMQ prefixes the blocking Redis connection with the queue's client name.
export function workerNameSuffix(id: string, concurrency: number, name = "") {
  const label = (value = "") => value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100);
  const service = label(process.env.STACK_WORKER_SERVICE ?? process.env.DOCKER_SERVICE_NAME);
  const metadata = [id, Date.now(), label(hostname()), process.pid, service, concurrency];
  return `:w:${name}:stack:${metadata.join(":")}`;
}

// Older and non-Stack workers may publish only the BullMQ worker name.
export function parseWorkerNameSuffix(suffix: string) {
  const name = suffix.startsWith(":w:") ? suffix.slice(3) : suffix;
  const match =
    /:stack:([a-f0-9-]{36}):(\d{13}):([\w.-]{0,100}):(\d{1,10}):([\w.-]{0,100}):(\d{1,10})$/.exec(
      name,
    );
  if (!match) return { name: name.slice(0, 128) };
  const [, id, started, host, pid, service, concurrency] = match;
  return {
    name: name.slice(0, match.index).slice(0, 128),
    identity: {
      id,
      started: Number(started),
      host,
      pid: Number(pid),
      service,
      concurrency: Number(concurrency),
    },
  };
}
