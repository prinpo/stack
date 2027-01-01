import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { command } from "./command";
import { localDocker } from "./services";

assert.ok(localDocker(), "Container smoke requires a local Docker socket");

const cwd = fileURLToPath(new URL("../../examples/fullstack/", import.meta.url));
const project = "stack-release-" + crypto.randomUUID();
const env = {
  ...process.env,
  DOCKER_BUILDKIT: "1",
  STACK_IMAGE: project + ":runtime",
  STACK_DATABASE_IMAGE: project + ":database",
  STACK_HTTP_PORT: "0",
  STACK_MAIL_PORT: "0",
  BETTER_AUTH_URL: "http://127.0.0.1:3000",
  BETTER_AUTH_SECRET: crypto.randomUUID() + crypto.randomUUID(),
};
const docker = (...args: string[]) => command(["docker", ...args], cwd, env);
const compose = (...args: string[]) =>
  docker("compose", "-p", project, "-f", "docker-compose.production.yml", ...args);

using cleanup = new DisposableStack();
for (const [service, image] of [
  ["app", env.STACK_IMAGE],
  ["database", env.STACK_DATABASE_IMAGE],
]) {
  compose("build", service);
  cleanup.defer(() => {
    docker("image", "rm", image);
  });
  const bytes = Number(docker("image", "inspect", "--format", "{{.Size}}", image));
  console.log(`${service} image: ${bytes} bytes`);
  assert.ok(bytes > 0 && bytes <= 550_000_000, "Image exceeds 550 MB");
  docker(
    "run",
    "--rm",
    "--network=none",
    "--read-only",
    "--entrypoint",
    "bun",
    image,
    "--eval",
    `
    if (process.getuid() === 0 || !Bun.file(".stack-inventory.json").size || await Bun.file(".env").exists())
      throw new Error("Expected an unprivileged standalone image");
  `,
  );
}
cleanup.defer(() => {
  compose("--profile", "migrate", "down", "--volumes");
});
compose("run", "--rm", "--no-deps", "database");
// Check the result before HTTP can apply its own managed migrations.
compose(
  "run",
  "--rm",
  "--no-deps",
  "--entrypoint",
  "bun",
  "app",
  "--eval",
  `
  import { Database } from "bun:sqlite";
  const db = new Database("/data/application.sqlite", { readonly:true });
  db.query("SELECT * FROM job_results LIMIT 1").get();
  db.close();
`,
);
compose("up", "--no-build", "--wait", "--wait-timeout", "90", "app");
compose("run", "--rm", "--no-deps", "worker", "worker", "--check");
compose("up", "--no-build", "--wait", "--wait-timeout", "90", "worker");
const origin = "http://" + compose("port", "app", "3000");
const result = await fetch(origin + "/api/jobs/format", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ text: "release" }),
  signal: AbortSignal.timeout(15000),
});
assert.equal(result.status, 200);
assert.deepEqual(await result.json(), { text: "RELEASE", length: 7 });
console.log("Nonroot database, HTTP and worker smoke passed.");
