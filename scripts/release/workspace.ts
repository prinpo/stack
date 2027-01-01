import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { command } from "./command";
import { withReleaseServices } from "./services";
import { apps, writeWorkspace } from "./workspace-fixture";

const cli = "./node_modules/.bin/stack";

function launch(cwd: string, env: NodeJS.ProcessEnv, role: "worker" | "start") {
  const child = Bun.spawn([cli, role], { cwd, env, stdout: "ignore", stderr: "inherit" });
  return {
    child,
    async [Symbol.asyncDispose]() {
      if (child.exitCode !== null) throw new Error(`${role} exited early (${child.exitCode})`);
      child.kill("SIGTERM");
      const timeout = setTimeout(() => child.kill("SIGKILL"), 10000);
      try {
        const status = await child.exited;
        assert.ok(status === 0 || status === 143, `${role} shutdown failed (${status})`);
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}

async function serve(cwd: string, env: NodeJS.ProcessEnv) {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = String(probe.port);
  probe.stop();
  const origin = "http://127.0.0.1:" + port;
  const server = launch(cwd, { ...env, PORT: port, APP_ORIGIN: origin }, "start");
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline && server.child.exitCode === null) {
    try {
      const response = await fetch(origin, { signal: AbortSignal.timeout(1000) });
      await response.body?.cancel();
      return { ...server, origin };
    } catch {
      await Bun.sleep(100);
    }
  }
  await server[Symbol.asyncDispose]();
  throw new Error("Timed out waiting for " + cwd);
}

async function request(url: string, init?: RequestInit) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 200, `${url} returned ${response.status}`);
  return response;
}

/** All CLI calls after relocation must work with neither a source checkout nor parent dependencies. */
export async function validateWorkspace(tarball: string, version: string) {
  const root = await mkdtemp(join(tmpdir(), "stack-packed-workspace-"));
  const source = join(root, "source");
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    HOST: "127.0.0.1",
    VARLOCK_TELEMETRY_DISABLED: "1",
    BETTER_AUTH_TELEMETRY: "0",
    NO_COLOR: "1",
  };
  try {
    await writeWorkspace(source, tarball);
    command(["bun", "install", "--ignore-scripts"], source, env);
    const installed = join(source, cli);
    assert.equal(command([installed, "--version"], source, env), version);
    for (const app of apps) {
      const cwd = join(source, "apps", app);
      if (app === "web") command(["bun", "--no-env-file", "proxy.ts"], cwd, env);
      if (app === "auth") command([installed, "auth", "generate"], cwd, env);
      if (app === "auth" || app === "jobs")
        command([installed, "db", "generate", "--name", "initial"], cwd, env);
      const limit = app === "auth" || app === "jobs" ? "55MB" : "24MB";
      command(
        [installed, "build", "--standalone", "--strict-tracing", "--max-size", limit],
        cwd,
        env,
      );
      await rename(join(cwd, "dist/standalone"), join(root, app));
    }
    await rm(source, { recursive: true });
    for (const app of apps) {
      const cwd = join(root, app);
      const usage = command([cli, "--help"], cwd, env);
      assert.match(usage, /verify/);
      assert.doesNotMatch(usage, /Initialize a Stack application/);
      command([cli, "verify", "--standalone"], cwd, env);
      assert.equal(command([cli, "--version"], cwd, env), version);
    }
    await using web = await serve(join(root, "web"), env);
    const html = await (await request(web.origin)).text();
    const script = /src="(\/assets\/[^"]+\.js)"/.exec(html);
    assert.ok(script, "Missing built frontend script");
    assert.match(await (await request(web.origin + script[1])).text(), /packed workspace/);

    await using auth = await serve(join(root, "auth"), {
      ...env,
      DATABASE_URL: "sqlite://auth.sqlite",
      BETTER_AUTH_SECRET: crypto.randomUUID() + crypto.randomUUID(),
      WEB_ORIGIN: web.origin,
    });
    const email = "release@example.com";
    const signup = await request(auth.origin + "/api/auth/sign-up/email", {
      method: "POST",
      headers: { Origin: web.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Release", email, password: crypto.randomUUID() }),
    });
    const cookie = signup.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    assert.ok(cookie, "Missing session cookie");
    assert.equal(
      await (await request(auth.origin + "/session", { headers: { cookie } })).text(),
      email,
    );

    const external = join(root, "external");
    const externalEnv = { ...env, DATABASE_URL: join(root, "external.sqlite") };
    assert.ok(!existsSync(join(external, "dist/database")));
    command([cli, "run", "provision", "--", "relocated"], external, externalEnv);
    await using reports = await serve(external, externalEnv);
    assert.deepEqual(await (await request(reports.origin + "/reports/current")).json(), {
      value: "packed workspace:private template:relocated",
    });

    await withReleaseServices(root, async (settings) => {
      const jobs = join(root, "jobs");
      const deployment = { ...env, ...settings };
      await using api = await serve(jobs, deployment);
      command([cli, "worker", "--check"], jobs, deployment);
      const count = () =>
        JSON.parse(
          command(
            [cli, "jobs", "status", "--registry", "dist/server/src/server/jobs.ts", "--json"],
            jobs,
            deployment,
          ),
        ).queues[0].workers;
      assert.equal(count(), 0, "Worker preflight registered a consumer");
      {
        await using _worker = launch(jobs, deployment, "worker");
        const receipt = await request(api.origin + "/api/receipt", { method: "POST" });
        assert.equal(await receipt.text(), "packed workspace:released");
        assert.equal(count(), 1, "Missing worker heartbeat after job completion");
      }
      assert.equal(count(), 0, "Worker left a heartbeat after graceful shutdown");
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [tarball, version] = process.argv.slice(2);
  assert.ok(tarball && version, "Expected the prepared tarball and release version");
  await validateWorkspace(tarball, version);
}
