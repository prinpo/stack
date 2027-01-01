import { expect, test } from "vite-plus/test";

import { configuration, listener, queues } from "./src/config";

test("the allowlist is bounded and distinguishes native, mixed and Stack queues", () => {
  expect(queues("mail, reports:native,images:stack").map((q) => q.telemetry)).toEqual([
    "mixed",
    "native",
    "stack",
  ]);
  for (const value of [
    "",
    "a,",
    "a,a:stack",
    "a:",
    "a:other",
    "a:stack:extra",
    "un\ntrusted",
    "ü".repeat(257),
    Array.from({ length: 101 }, (_, i) => "q" + i).join(","),
  ])
    expect(() => queues(value)).toThrow("WORKERS_QUEUES");
});

test("binding outside loopback requires an explicit origin", () => {
  expect(listener({}).origin.href).toBe("http://127.0.0.1:7085/");
  expect(listener({}).hostname).toBe("127.0.0.1");
  for (const WORKERS_ORIGIN of [
    undefined,
    "null",
    "http://workers.test",
    "https://bad:sensitive-value@workers.test",
    "https://workers.test/workers",
    "https://workers.test?token=x",
  ])
    expect(() => listener({ WORKERS_HOST: "0.0.0.0", WORKERS_ORIGIN })).toThrow("WORKERS_ORIGIN");
  for (const WORKERS_PORT of ["-1", "0", "65536", "1.2", ""])
    expect(() => listener({ WORKERS_PORT })).toThrow("WORKERS_PORT");
});

test("Redis errors hide credentials and service configuration never selects an app registry", async () => {
  const base = {
    WORKERS_QUEUES: "native",
    STACK_JOBS_DASHBOARD_REDIS_URL: "redis://wrong",
    WORKERS_REDIS_URL: "rediss://observer:sensitive-value@db:6380/3",
  };
  const config = await configuration(base);
  expect(config.store.target.redisUri).toBe("rediss://db:6380/3");
  expect(config.store.target.transport).toBe("TLS");
  expect(config.store.prefix).toBe("bull");
  for (const WORKERS_REDIS_URL of [
    undefined,
    "",
    "redis://sensitive-value@db",
    "https://sensitive-value@localhost",
    "redis://sensitive-value@localhost/0?db=1",
    "redis://sensitive-value@localhost/-1",
  ])
    await expect(configuration({ ...base, WORKERS_REDIS_URL })).rejects.toThrow(
      /^(?!.*sensitive-value).*Redis|^Set exactly one/,
    );
  await expect(configuration({ ...base, WORKERS_REDIS_URL_FILE: "secret" })).rejects.toThrow(
    "exactly one",
  );
  await expect(
    configuration({
      ...base,
      WORKERS_REDIS_URL: undefined,
      WORKERS_REDIS_URL_FILE: "/no-such-secret/file",
    }),
  ).rejects.toThrow("Invalid Redis URL");
});
