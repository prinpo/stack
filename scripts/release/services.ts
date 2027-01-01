import { spawnSync } from "node:child_process";

import { command } from "./command";

const postgres = "postgres:17-alpine";
const redis = "redis:8.2-alpine";

// A published loopback port belongs to the daemon host. With a remote context
// the same port here could point at a completely unrelated local service.
export function localDocker() {
  const context = spawnSync(
    "docker",
    ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"],
    {
      encoding: "utf8",
      timeout: 5000,
    },
  );
  return context.status === 0 && context.stdout.trim().startsWith("unix://");
}

/** Never borrow an application's database or queues, even on a developer machine. */
export async function withReleaseServices(
  cwd: string,
  check: (settings: { DATABASE_URL: string; JOBS_REDIS_URL: string }) => Promise<void>,
) {
  const mode = process.env.STACK_RELEASE_SERVICES ?? "auto";
  if (!["auto", "required", "off"].includes(mode))
    throw new Error("Expected STACK_RELEASE_SERVICES=auto, required or off");
  if (mode === "off") {
    console.log("Skipping live PostgreSQL + Redis release check (STACK_RELEASE_SERVICES=off).");
    return;
  }
  const docker = (...args: string[]) => command(["docker", ...args], cwd);
  if (
    !localDocker() ||
    (mode === "auto" &&
      spawnSync("docker", ["image", "inspect", postgres, redis], { stdio: "ignore", timeout: 5000 })
        .status !== 0)
  ) {
    if (mode === "required") throw new Error("Release checks require a local Docker socket");
    console.log(
      "Skipping live PostgreSQL + Redis release check. Set STACK_RELEASE_SERVICES=required to require Docker and both images.",
    );
    return;
  }
  const password = crypto.randomUUID();
  using containers = new DisposableStack();
  async function service(port: number, args: string[], probe: string[]) {
    const id = docker("run", "--rm", "-d", "-p", "127.0.0.1::" + port, ...args);
    containers.defer(() => {
      docker("rm", "--force", "--volumes", id);
    });
    const deadline = Date.now() + 30_000;
    while (
      spawnSync("docker", ["exec", id, ...probe], { stdio: "ignore", timeout: 2000 }).status !== 0
    ) {
      if (Date.now() >= deadline)
        throw new Error(`Release service on port ${port} failed to become ready`);
      await Bun.sleep(200);
    }
    const match = /^127\.0\.0\.1:(\d+)$/.exec(docker("port", id, port + "/tcp"));
    if (!match) throw new Error("Expected a disposable loopback port");
    return match[1];
  }
  const pgPort = await service(
    5432,
    ["--tmpfs", "/var/lib/postgresql/data", "-e", "POSTGRES_PASSWORD=" + password, postgres],
    ["pg_isready", "-h", "127.0.0.1", "-U", "postgres"],
  );
  const redisPort = await service(
    6379,
    ["--tmpfs", "/data", redis, "redis-server", "--save", "", "--appendonly", "no"],
    ["redis-cli", "ping"],
  );
  await check({
    DATABASE_URL: `postgresql://postgres:${password}@127.0.0.1:${pgPort}/postgres`,
    JOBS_REDIS_URL: `redis://127.0.0.1:${redisPort}`,
  });
  console.log("Packed worker completed a Redis job against disposable PostgreSQL.");
}
