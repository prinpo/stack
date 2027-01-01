import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, test } from "vite-plus/test";

import { dependencies, devDependencies, version } from "../package.json";
import { stackCli as cli, createTestDirectory, stackRoot } from "./test-utils/directory";
import { freePort, listenOnTestPort } from "./test-utils/port";

const directories: string[] = [];
const processes: ReturnType<typeof spawn>[] = [];
afterEach(async () => {
  for (const child of processes.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await once(child, "exit");
    }
  }
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function project(files: Record<string, string> = {}) {
  const cwd = await createTestDirectory("cli");
  directories.push(cwd);
  await writeFiles(cwd, files);
  return cwd;
}

async function writeFiles(cwd: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(cwd, path, ".."), { recursive: true });
    await writeFile(join(cwd, path), content);
  }
}

function cliEnvironment(overrides: NodeJS.ProcessEnv = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env, VARLOCK_TELEMETRY_DISABLED: "1", NO_COLOR: "1" };
  for (const key of Object.keys(env)) {
    if (
      /^(?:_+VARLOCK|NODE_ENV$|APP_ORIGIN$|APP_ENV$|HOST$|PORT$|PORTLESS_URL$|LOG_DIR$|CLI_)/.test(
        key,
      )
    )
      delete env[key];
  }
  return { ...env, ...overrides };
}

function run(cwd: string, args: string[], overrides: NodeJS.ProcessEnv = {}, entry = cli) {
  return spawnSync("bun", ["--no-env-file", entry, ...args], {
    cwd,
    env: cliEnvironment(overrides),
    encoding: "utf8",
    timeout: 20_000,
  });
}

test.each([
  ["dev", "--workers=separate"],
  ["worker", "--dev"],
])("%s rejects the removed %s flag", async (command, flag) => {
  const result = run(await project(), [command, flag]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`Unexpected arguments: ${flag}`);
});

test("doctor explains inferred capabilities without resolving application credentials", async () => {
  const cwd = await project({
    "src/index.html": "<html><head></head></html>",
    "env/server/.env.schema": "# @required\nCLI_SECRET=exec(`exit 97`)\n",
  });
  const result = run(cwd, ["doctor", "--json"]);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    frontend: { enabled: true, reason: "Found src/index.html" },
    backend: { enabled: false, reason: "Missing src/server/index.ts" },
    env: { client: false, server: true },
    compose: { enabled: false, reason: "Missing docker-compose.dev.yml" },
  });
});

test("doctor distinguishes disabled Compose and migration discovery from missing files", async () => {
  const cwd = await project({
    "src/server/index.ts": "",
    "docker-compose.dev.yml": "services: {}",
    "drizzle.config.ts": 'throw new Error("operator configuration must not execute");',
    "stack.config.ts": `import { defineConfig } from "@prinpo/stack/config";
export default defineConfig({ compose: { dev: "external" }, database: "external" });`,
  });
  const result = run(cwd, ["doctor", "--json"]);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    config: { source: "stack.config.ts" },
    compose: {
      enabled: false,
      reason: "docker-compose.dev.yml disabled (config override: external)",
    },
    previewCompose: { enabled: false, reason: "Missing docker-compose.preview.yml" },
    database: { enabled: false, ready: true, reason: expect.stringContaining("config override") },
  });
  await writeFile(join(cwd, "stack.config.ts"), 'export default { database: "managed" };');
  const managed = run(cwd, ["doctor", "--json"]);
  expect(managed.status).toBe(1);
  expect(JSON.parse(managed.stdout).database).toMatchObject({
    enabled: true,
    ready: false,
    reason: expect.stringContaining("config override: managed"),
  });
});

test("doctor reports missing lifecycle scripts without running configured scripts", async () => {
  const cwd = await project({
    "src/server/index.ts": "",
    "stack.config.ts":
      'export default { scripts: { dev: { pre: "prepare:dev", post: "cleanup:dev" }, preview: undefined, build: { pre: undefined } } };',
    "package.json": JSON.stringify({ scripts: { "prepare:dev": "touch script-ran" } }),
  });
  const inspection = run(cwd, ["doctor", "--json"]);
  expect(inspection.status).toBe(1);
  expect(JSON.parse(inspection.stdout).config.scripts).toEqual([
    { command: "dev", phase: "pre", name: "prepare:dev", ready: true },
    { command: "dev", phase: "post", name: "cleanup:dev", ready: false },
  ]);
  await expect(readFile(join(cwd, "script-ran"))).rejects.toThrow();
});

test("doctor rejects a misspelled configuration option", async () => {
  const cwd = await project({
    "src/server/index.ts": "",
    "stack.config.ts": 'export default { compose: { develop: "external" } };',
  });
  const result = run(cwd, ["doctor"]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Invalid Stack configuration in stack.config.ts");
  expect(result.stderr).toContain('compose: Unrecognized key: "develop"');
});

test("doctor reports the default and target locales from gt.config.json", async () => {
  const cwd = await project({
    "src/index.html": "",
    "gt.config.json": '{"defaultLocale":"en","locales":["pl","en"]}',
  });
  const result = run(cwd, ["doctor", "--json"]);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).i18n).toMatchObject({
    enabled: true,
    defaultLocale: "en",
    locales: ["en", "pl"],
  });
  expect(run(cwd, ["doctor"]).stdout).toContain("en (default), pl");
});

test("i18n forwards native GT options from the application directory", async () => {
  const cwd = await project({
    "package.json": '{"name":"stack-i18n-fixture","private":true}',
    "translations.json": JSON.stringify({
      defaultLocale: "en",
      locales: ["fr-ca"],
      files: { json: { include: ["src/i18n/client/[locale].json"] } },
    }),
    "src/i18n/client/en.json": '{"title":"Welcome"}',
  });
  const versionResult = run(cwd, ["i18n", "--version"]);
  expect(versionResult.status, versionResult.stderr).toBe(0);
  expect(versionResult.stdout.trim()).toBe(dependencies.gt);

  const result = run(cwd, ["i18n", "translate", "--config", "translations.json", "--dry-run"], {
    GT_PROJECT_ID: "",
    GT_API_KEY: "",
  });
  expect(result.status, result.stderr).toBe(0);
  const output = result.stdout + result.stderr;
  expect(output).toContain("src/i18n/client/en.json");
  expect(output).toContain("Dry run: No files were sent");
  expect(await readdir(join(cwd, "src/i18n/client"))).toEqual(["en.json"]);
});

test("i18n preserves native GT command failures", async () => {
  const result = run(await project(), ["i18n", "unknown-command"]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("unknown command 'unknown-command'");
});

test.each([false, true])(
  "frontend capability requires src/index.html with backend=%s",
  async (backend) => {
    const cwd = await project({
      "index.html": "<html><head></head></html>",
      ...(backend ? { "src/server/index.ts": "" } : {}),
    });
    const old = run(cwd, ["doctor", "--json"]);
    expect(old.status).toBe(1);
    expect(JSON.parse(old.stdout).frontend).toMatchObject({
      enabled: false,
      reason: expect.stringContaining("src/index.html"),
    });
    for (const command of ["dev", "build"]) {
      const result = run(cwd, [command]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("move the root index.html into src/");
    }
    await mkdir(join(cwd, "src"), { recursive: true });
    await writeFile(join(cwd, "src/index.html"), "<html><head></head></html>");
    await rm(join(cwd, "index.html"));
    const current = run(cwd, ["doctor", "--json"]);
    expect(current.status, current.stderr).toBe(0);
    expect(JSON.parse(current.stdout).frontend).toMatchObject({
      enabled: true,
      reason: "Found src/index.html",
    });
  },
);

test.each(["codegen", "load", "run"])(
  "env %s rejects generation outside src/env-gen before writes or credential resolution",
  async (operation) => {
    const cwd = await project({
      "env/server/.env.schema":
        "# @redact=false @preventLeaks=false\n# @generateTsTypes(path=../../src/env/server.ts,exposeEnv=local,icons=false)\n# ---\n# @dynamic @required\nTOKEN=exec(`printf resolved > provider-ran; exit 97`)\n",
    });
    const result = run(cwd, [
      "env",
      operation,
      ...(operation === "run" ? ["--", "bun", "--eval", "console.log('unexpected')"] : []),
    ]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("src/env-gen");
    await expect(readFile(join(cwd, "src/env/server.ts"))).rejects.toThrow();
    await expect(readFile(join(cwd, "provider-ran"))).rejects.toThrow();
  },
);

test("doctor reports local Compose files without invoking Docker or parsing configuration", async () => {
  const cwd = await project({
    "src/server/index.ts": "",
    "docker-compose.dev.yml": "malformed compose file",
    "docker-compose.preview.yml": "another malformed compose file",
    "env/server/.env.schema": "# @import(./missing)\n# ---\n",
    "bin/docker": "#!/bin/sh\nprintf invoked > docker-invoked\nexit 99\n",
  });
  await chmod(join(cwd, "bin/docker"), 0o755);
  const env = { PATH: `${join(cwd, "bin")}:${process.env.PATH}` };
  const result = run(cwd, ["doctor", "--json"], env);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).compose).toEqual({
    enabled: true,
    reason: "Found docker-compose.dev.yml",
  });
  const human = run(cwd, ["doctor"], env);
  expect(human.status, human.stderr).toBe(0);
  expect(human.stdout).toContain("Local dependencies");
  expect(JSON.parse(result.stdout).previewCompose.enabled).toBe(true);
  expect(human.stdout).toContain("Found docker-compose.preview.yml");
  expect(human.stdout).toContain("Found docker-compose.dev.yml");
  await expect(readFile(join(cwd, "docker-invoked"))).rejects.toThrow();
});

test.each(["alias", "directory"])("doctor does not enable Compose for an %s", async (kind) => {
  const cwd = await project({ "src/index.html": "", "compose.dev.yml": "services: {}\n" });
  if (kind === "directory") await mkdir(join(cwd, "docker-compose.dev.yml"));
  const result = run(cwd, ["doctor", "--json"]);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).compose).toEqual({
    enabled: false,
    reason: "Missing docker-compose.dev.yml",
  });
  const human = run(cwd, ["doctor"]);
  expect(human.stdout).toContain("○ Development Compose");
  expect(human.stdout).toContain("Missing docker-compose.dev.yml");
});

test("a Compose file alone does not make doctor detect an application", async () => {
  const cwd = await project({ "docker-compose.dev.yml": "services: {}\n" });
  const result = run(cwd, ["doctor", "--json"]);
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({
    frontend: { enabled: false },
    backend: { enabled: false },
    compose: { enabled: true },
  });
});

test("environment loading composes owned defaults and selects staging independently of NODE_ENV", async () => {
  const cwd = await project({
    "env/server/.env.schema":
      "# @redact=false @preventLeaks=false\n# ---\n# @public\nCLI_NAME=default\n",
    "env/server/.env.staging": "CLI_NAME=staging-value\n",
  });
  const result = run(cwd, ["env", "load", "--env", "staging", "--format", "json"], {
    NODE_ENV: "production",
  });
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    HOST: "127.0.0.1",
    PORT: 3000,
    NODE_ENV: "production",
    APP_ENV: "staging",
    CLI_NAME: "staging-value",
  });
});

test("env run reuses its validated server graph and hydrates the independently selected client profile", async () => {
  const cwd = await project({
    "env/server/.env.schema":
      "# @redact=false @preventLeaks=false\n# ---\n# @public @dynamic\nCLI_SERVER=exec(`printf x >> resolutions; printf ready`)\n",
    "env/client/.env.schema":
      "# @redact=false @preventLeaks=false\n# ---\n# @public @dynamic @required\nCLI_CLIENT=\n",
    "env/client/.env.staging": "CLI_CLIENT=staging-client\n",
  });
  const result = run(
    cwd,
    [
      "env",
      "run",
      "--env",
      "staging",
      "--",
      "bun",
      "--no-env-file",
      "--eval",
      'const { loadServerEnv } = await import("@prinpo/stack/env/server"); const config = await loadServerEnv(); console.log(JSON.stringify({ mode: config.mode, profile: config.profile, client: config.clientValues, count: await Bun.file("resolutions").text() }));',
    ],
    { NODE_ENV: "production" },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout.trim())).toEqual({
    mode: "production",
    profile: "staging",
    client: { CLI_CLIENT: "staging-client" },
    count: "x",
  });
});

test("logs uses profile-specific LOG_DIR without resolving unrelated credentials", async () => {
  const cwd = await project({
    "env/server/.env.schema":
      "# @redact=false @preventLeaks=false\n# ---\n# @public @dynamic\nLOG_DIR=.evlog/logs\nCLI_SECRET=exec(`exit 97`)\n",
    "env/server/.env.staging": "LOG_DIR=staging-logs\n",
    "staging-logs/2026-10-31.jsonl":
      JSON.stringify({
        timestamp: "2026-10-31T10:00:00.000Z",
        level: "error",
        service: "fixture",
        environment: "production",
        message: "failed request",
        requestId: "request-42",
      }) + "\n",
  });
  const result = run(cwd, ["logs", "errors", "--env", "staging", "--json"]);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    count: 1,
    events: [{ requestId: "request-42" }],
  });
});

test("backend builds clear stale frontend output and start from a successful manifest without sources", async () => {
  const cwd = await project({
    "src/server/index.ts":
      "console.log(JSON.stringify({ runtime: !!process.versions.bun, mode: process.env.NODE_ENV, profile: process.env.APP_ENV }));",
    "env/server/.env.schema":
      "# @redact=false @preventLeaks=false\n# ---\n# @required\nCLI_SECRET=exec(`exit 97`)\n",
    "dist/client/index.html": "stale frontend",
  });
  const build = run(cwd, ["build"]);
  expect(build.status, build.stdout + build.stderr).toBe(0);
  expect(JSON.parse(await readFile(join(cwd, "dist/manifest.json"), "utf8"))).toMatchObject({
    version: 3,
    frontend: false,
    backend: true,
  });
  await expect(readFile(join(cwd, "dist/client/index.html"), "utf8")).rejects.toThrow();
  await rm(join(cwd, "src"), { recursive: true });
  const start = run(cwd, ["start", "--env", "staging"]);
  expect(start.status, start.stderr).toBe(0);
  expect(JSON.parse(start.stdout)).toEqual({
    runtime: true,
    mode: "production",
    profile: "staging",
  });
});

test.each([false, true])(
  "build publishes its manifest only after a successful post script (fails=%s)",
  async (fails) => {
    const cwd = await project({
      "src/server/index.ts": "",
      "dist/manifest.json": "stale",
      "stack.config.ts":
        'export default { scripts: { build: { pre: "prepare:build", post: "finish:build" } } };',
      "node_modules/.bin/stack-prepare-fixture": `#!/bin/sh\nprintf '%s/%s/%s\\n' "$npm_lifecycle_event" "$APP_ENV" "$NODE_ENV"\n`,
      "package.json": JSON.stringify({
        scripts: {
          "prepare:build": "stack-prepare-fixture > phases",
          "finish:build": `test -f dist/server/index.js && test ! -e dist/manifest.json && printf 'post\\n' >> phases || exit 39; exit ${fails ? 23 : 0}`,
        },
      }),
    });
    await chmod(join(cwd, "node_modules/.bin/stack-prepare-fixture"), 0o755);
    const result = run(cwd, ["build", "--env", "staging"]);
    expect(result.status, result.stderr).toBe(fails ? 23 : 0);
    expect(await readFile(join(cwd, "phases"), "utf8")).toBe(
      "prepare:build/staging/production\npost\n",
    );
    if (fails) await expect(readFile(join(cwd, "dist/manifest.json"))).rejects.toThrow();
    else
      expect(JSON.parse(await readFile(join(cwd, "dist/manifest.json"), "utf8")).version).toBe(3);
  },
);

test("production reads startup scripts from the build and skips them in worker readiness checks", async () => {
  const cwd = await project({
    "stack.config.ts":
      'export default { scripts: { start: { pre: "prepare:http" }, worker: { pre: "prepare:worker" } } };',
    "package.json": JSON.stringify({
      scripts: {
        "prepare:http": `printf 'pre-http:%s\\n' "$APP_ENV" >> phases; exit "\${CLI_SCRIPT_STATUS:-0}"`,
        "prepare:worker": "printf 'pre-worker\\n' >> phases",
      },
    }),
    "src/server/index.ts": 'await Bun.write("http-ran", "http");',
    "src/server/worker.ts": 'console.log(process.env._STACK_JOBS_CHECK ? "check" : "worker");',
  });
  const build = run(cwd, ["build"]);
  expect(build.status, build.stderr).toBe(0);
  await rm(join(cwd, "stack.config.ts"));
  await rm(join(cwd, "src"), { recursive: true });
  const failure = run(cwd, ["start", "--env", "staging"], { CLI_SCRIPT_STATUS: "17" });
  expect(failure.status, failure.stderr).toBe(17);
  await expect(readFile(join(cwd, "http-ran"))).rejects.toThrow();
  const start = run(cwd, ["start", "--env", "production"]);
  expect(start.status, start.stderr).toBe(0);
  expect(await readFile(join(cwd, "http-ran"), "utf8")).toBe("http");
  const check = run(cwd, ["worker", "--check"]);
  expect(check.status, check.stderr).toBe(0);
  expect(check.stdout.trim()).toBe("check");
  const worker = run(cwd, ["worker"]);
  expect(worker.status, worker.stderr).toBe(0);
  expect(worker.stdout.trim()).toBe("worker");
  expect(await readFile(join(cwd, "phases"), "utf8")).toBe(
    "pre-http:staging\npre-http:production\npre-worker\n",
  );
});

test("a failed rebuild invalidates the previous manifest and cannot start partial output", async () => {
  const cwd = await project({ "src/server/index.ts": 'console.log("built");' });
  expect(run(cwd, ["build"]).status).toBe(0);
  await writeFile(join(cwd, "src/server/index.ts"), "this is not typescript !!!");
  const failed = run(cwd, ["build"]);
  expect(failed.status).not.toBe(0);
  expect(failed.stdout).not.toContain("Build complete");
  const result = run(cwd, ["start"]);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Run stack build");
});

function launch(cwd: string, args: string[], env: NodeJS.ProcessEnv, entry = cli) {
  const child = spawn("bun", ["--no-env-file", entry, ...args], {
    cwd,
    env: cliEnvironment(env),
    stdio: ["ignore", "pipe", "pipe"],
  });
  processes.push(child);
  let output = "";
  child.stdout?.on("data", (data) => {
    output += data;
  });
  child.stderr?.on("data", (data) => {
    output += data;
  });
  return { child, output: () => output };
}

test.each([
  ["dev", true, true, true],
  ["dev", { actions: false }, false, true],
  ["dev", { payloads: false }, true, false],
  ["preview", true, false, false],
  ["preview", { actions: true }, true, false],
  ["preview", { payloads: true }, false, true],
] as const)(
  "%s owns one private jobs dashboard with %j",
  async (command, policy, actions, payloads) => {
    const profile = command === "dev" ? "development" : "preview";
    const mode = command === "dev" ? "development" : "production";
    const cwd = await project({
      "stack.config.ts": `import { defineConfig } from "@prinpo/stack/config";
      export default defineConfig({ jobsDashboard: { ${command}: ${JSON.stringify(policy)} } });`,
      "src/server/worker.ts": 'console.log("worker-ready"); setInterval(() => {}, 1000);',
      "src/server/jobs.ts": `
      console.log("registry", process.env.APP_ENV, process.env.NODE_ENV, process.pid);
      export const jobs = { connection: {}, queues: { mail: { name: "mail", jobs: {} } } };
    `,
    });
    const doctor = run(cwd, ["doctor", "--json"]);
    expect(JSON.parse(doctor.stdout).config.jobsDashboard).toEqual({ [command]: policy });
    const access = actions ? "Actions enabled" : "Read only";
    const visibility = payloads ? "Payloads visible (sensitive)" : "Payloads hidden";
    expect(run(cwd, ["doctor"]).stdout).toContain(`${access} · ${visibility}`);
    if (command === "preview") {
      const build = run(cwd, ["build"]);
      expect(build.status, build.stderr).toBe(0);
      const manifest = JSON.parse(await readFile(join(cwd, "dist/manifest.json"), "utf8"));
      expect(manifest.config).not.toHaveProperty("jobsDashboard");
    }
    const app = launch(cwd, [command, "--env", profile], {});
    const links = () => app.output().match(/http:\/\/127\.0\.0\.1:\d+\/#\w{64}/g) ?? [];
    await expect.poll(() => links().length).toBe(1);
    const registry = /\[dashboard\] registry (\w+) (\w+) (\d+)/.exec(app.output());
    expect(registry?.slice(1, 3)).toEqual([profile, mode]);
    expect(app.output()).toContain(`${access} · Local`);
    expect(app.output()).toContain(visibility);
    const { origin } = new URL(links()[0]!);
    expect((await fetch(origin)).status).toBe(200);
    expect((await fetch(origin + "/snapshot")).status).toBe(401);
    const write = await fetch(origin + "/actions", { method: "POST", headers: { origin } });
    expect(write.status).toBe(actions ? 401 : 405);
    if (command === "dev") {
      await writeFile(
        join(cwd, "src/server/worker.ts"),
        'console.log("reloaded"); setInterval(() => {}, 1000);',
      );
      await expect.poll(app.output).toContain("reloaded");
      expect(links()).toHaveLength(1);
      expect((await fetch(origin)).status).toBe(200);
    }
    app.child.kill("SIGTERM");
    await once(app.child, "exit");
    expect(() => process.kill(Number(registry![3]), 0)).toThrow(
      expect.objectContaining({ code: "ESRCH" }),
    );
  },
);

test.each([
  ["dev", "production", { dev: true }],
  ["preview", "prod", { preview: { actions: true, payloads: true } }],
  ["dev", "development", { dev: false }],
  ["dev", "development", { preview: true }],
  ["preview", "development", { dev: true }],
] as const)("%s skips the dashboard for %s with %j", async (command, profile, jobsDashboard) => {
  const cwd = await project({
    "stack.config.ts": `export default ${JSON.stringify({ jobsDashboard })};`,
    "src/server/worker.ts": 'console.log("worker-ready"); await Bun.sleep(350); process.exit(9);',
    "src/server/jobs.ts": 'await Bun.write("registry-loaded", "yes");',
  });
  if (command === "preview") expect(run(cwd, ["build"]).status).toBe(0);
  const result = run(cwd, [command], { APP_ENV: profile });
  expect(result.status, result.stderr).toBe(9);
  expect(result.stdout).toContain("worker-ready");
  expect(result.stderr + result.stdout).not.toContain("[dashboard]");
  expect(await Bun.file(join(cwd, "registry-loaded")).exists()).toBe(false);
});

test("dashboard startup failure leaves the application running", async () => {
  const cwd = await project({
    "stack.config.ts": "export default { jobsDashboard: { dev: true } };",
    "src/server/worker.ts": 'console.log("worker-ready"); setInterval(() => {}, 1000);',
    "src/server/jobs.ts":
      'export const jobs = { connection: { host: "redis.example" }, queues: { mail: { name: "mail", jobs: {} } } };',
  });
  const app = launch(cwd, ["dev"], {});
  await expect.poll(app.output).toContain("Non-local Redis requires --remote");
  await writeFile(
    join(cwd, "src/server/worker.ts"),
    'console.log("still-running"); setInterval(() => {}, 1000);',
  );
  await expect.poll(app.output).toContain("still-running");
});

test.each(["start", "preview"])(
  "%s serves built frontend-only assets and staging values without backend credentials or sources",
  async (command) => {
    const cwd = await project({
      "src/index.html": "<html><head></head><body>Built frontend</body></html>",
      "src/public/asset.txt": "static asset",
      "env/server/.env.schema":
        "# @redact=false @preventLeaks=false\n# ---\nCLI_SECRET=exec(`exit 97`)\n",
      "env/client/.env.schema":
        "# @redact=false @preventLeaks=false\n# ---\n# @public @dynamic @required\nCLI_PUBLIC=\n",
      "env/client/.env.staging": "CLI_PUBLIC=staging-public\n",
    });
    const result = run(cwd, ["build"]);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    await rm(join(cwd, "src/index.html"));
    await using occupied = createServer();
    const requested = await listenOnTestPort(occupied);
    const args = [command, "--env", "staging"];
    if (command === "start") {
      const conflict = run(cwd, args, { PORT: String(requested) });
      expect(conflict.status, conflict.stderr).toBe(1);
      expect(conflict.stderr).toContain("EADDRINUSE");
      expect(conflict.stdout).not.toContain("Using port");
      await new Promise<void>((done) => occupied.close(() => done()));
    }
    const app = launch(cwd, args, { PORT: String(requested) });
    const listening = /App listening at (http:\/\/127\.0\.0\.1:\d+)/;
    await expect.poll(app.output).toMatch(listening);
    const origin = app.output().match(listening)![1];
    if (command === "start") expect(Number(new URL(origin).port)).toBe(requested);
    else expect(Number(new URL(origin).port)).toBeGreaterThan(requested);
    await expect
      .poll(async () => {
        try {
          return (await fetch(origin)).status;
        } catch {
          return app.output();
        }
      })
      .toBe(200);
    const html = await fetch(origin + "/nested/route", { headers: { accept: "text/html" } });
    expect(await html.text()).toContain("staging-public");
    expect(html.headers.get("cache-control")).toBe("no-store");
    expect(await (await fetch(origin + "/asset.txt")).text()).toBe("static asset");
    const head = await fetch(origin + "/index.html", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    expect((await fetch(origin + "/missing.js", { headers: { accept: "text/html" } })).status).toBe(
      404,
    );
    expect(
      (await fetch(origin + "/api/missing", { headers: { accept: "text/html" } })).status,
    ).toBe(404);
    expect(await readFile(join(cwd, "dist/client/index.html"), "utf8")).not.toContain(
      "staging-public",
    );
  },
  30_000,
);

test("client compilation uses APP_ENV independently of Vite mode and stays on Bun", async () => {
  const cwd = await project({
    "src/index.html":
      '<html><head></head><body><script type="module" src="/main.ts"></script></body></html>',
    "src/main.ts":
      'import { ENV } from "@prinpo/stack/env"; document.body.textContent = ENV.CLI_STATIC + ":" + import.meta.env.MODE;',
    "vite.config.ts":
      'import { defineConfig } from "vite-plus"; import { varlockVitePlugin } from "@prinpo/stack/env/vite"; if (!process.versions.bun) throw new Error("Tooling ran on Node"); export default defineConfig({ mode: "review", plugins: [varlockVitePlugin()], build: { minify: false } });',
    "env/client/.env.schema":
      "# @redact=false @preventLeaks=false\n# ---\n# @public @required\nCLI_STATIC=\n# @public @dynamic\nCLI_RUNTIME=exec(`exit 97`)\n",
    "env/client/.env.staging": "CLI_STATIC=staging-static\n",
    "env/client/.env.production": "CLI_STATIC=wrong-profile\n",
  });
  const result = run(cwd, ["build", "--env", "staging"]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const assets = join(cwd, "dist/client/assets");
  const files = await readdir(assets);
  const source = (
    await Promise.all(
      files
        .filter((file) => file.endsWith(".js"))
        .map((file) => readFile(join(assets, file), "utf8")),
    )
  ).join("\n");
  expect(source).toContain("staging-static");
  expect(source).toContain("review");
  expect(source).not.toContain("wrong-profile");
});

test("Portless routes two fullstack workspaces to independent frontends and private APIs", async () => {
  const root = await project({
    "package.json": '{"private":true,"workspaces":["apps/*","packages/*"]}',
    "packages/ui/package.json": '{"name":"@shop/ui","type":"module","exports":"./src/title.ts"}',
    "packages/ui/src/title.ts":
      'export const title = "initial"; if (import.meta.hot) import.meta.hot.accept();',
  });
  await mkdir(join(root, "node_modules/@shop"), { recursive: true });
  await symlink("../../packages/ui", join(root, "node_modules/@shop/ui"));
  const sharedPort = await freePort();
  async function workspace(name: string) {
    const cwd = join(root, "apps", name);
    await writeFiles(cwd, {
      "package.json": JSON.stringify({
        name,
        type: "module",
        dependencies: { "@shop/ui": "workspace:*" },
      }),
      "src/main.ts": 'import {title} from "@shop/ui"; document.title=title',
      "src/index.html": `<html><head></head><body>${name}</body></html>`,
      "src/routes/__root.tsx":
        'import { createRootRoute } from "@prinpo/stack/react"; export const Route = createRootRoute();',
      "vite.config.ts": `import { stack } from "@prinpo/stack/vite"; export default { plugins: [stack({ api: true })], server: { port: ${sharedPort} } };`,
      "src/server/index.ts":
        'import { startServer } from "@prinpo/stack/server"; await startServer(() => import("./app"));',
      "src/server/app.ts": `import { Elysia } from "@prinpo/stack/server"; import { ENV } from "@prinpo/stack/env";
        export const app = new Elysia().get("/api/health", () => ({ name: "${name}", port: ENV.PORT, url: ENV.APP_ORIGIN, revision: ENV.CLI_REVISION }));`,
      "env/server/.env.schema": "# @public @dynamic\nCLI_REVISION=first\n",
      "env/server/.env.development": `PORT=${sharedPort}\n`,
    });
    const port = await freePort();
    const url = `https://${name}.localhost`;
    const origin = `http://127.0.0.1:${port}`;
    return { cwd, name, port, url, origin };
  }
  const apps = [await workspace("shop"), await workspace("admin")];
  const running = apps.map(({ cwd, port, url }) =>
    launch(cwd, ["dev"], {
      HOST: "127.0.0.1",
      PORT: String(port),
      PORTLESS_URL: url,
    }),
  );
  const output = () => running.map((app) => app.output()).join("\n");
  const health = (origin: string) =>
    fetch(origin + "/api/health")
      .then((response) => response.json())
      .catch(output);
  const ports = new Set(apps.map(({ port }) => port));
  for (const { origin, name, url } of apps) {
    await expect
      .poll(() => health(origin), { timeout: 10_000 })
      .toMatchObject({
        name,
        url,
        port: expect.any(Number),
        revision: "first",
      });
    const html = await fetch(origin).then((response) => response.text());
    expect(html).toContain(`<body>${name}</body>`);
    expect(html).toContain("/@vite/client");
    const api = await health(origin);
    expect(ports.has(api.port)).toBe(false);
    ports.add(api.port);
    expect(await health(`http://127.0.0.1:${api.port}`)).toEqual(api);
  }

  const [shop, admin] = apps;
  // Both Vite servers must watch the linked source and broadcast an actual update.
  const sockets = [];
  try {
    const updates = [];
    for (const { origin } of apps) {
      const read = async (path: string) => (await fetch(origin + path)).text();
      const client = await read("/@vite/client");
      const token = client.match(/const wsToken = "([^"]+)"/)?.[1];
      const ws = new WebSocket(origin.replace("http:", "ws:") + "/?token=" + token, "vite-hmr");
      sockets.push(ws);
      const messages: string[] = [];
      ws.onmessage = (event) => messages.push(event.data);
      await expect.poll(() => messages.join(" ")).toContain("connected");
      const main = await read("/main.ts");
      const path = main.match(/"([^"]+title.ts[^"]*)"/)?.[1];
      expect(path, main).toBeDefined();
      expect(await read(path!)).toContain("initial");
      updates.push(messages);
    }
    await writeFile(
      join(root, "packages/ui/src/title.ts"),
      'export const title = "updated"; if (import.meta.hot) import.meta.hot.accept();',
    );
    for (const messages of updates)
      await expect
        .poll(() => messages.join(" "), { timeout: 5000 })
        .toMatch(/js-update.*title\.ts/);
    expect(output()).not.toContain("restarting servers");
  } finally {
    for (const ws of sockets) ws.close();
  }
  const before = await health(shop.origin);
  await writeFile(join(shop.cwd, "env/server/.env.development"), "CLI_REVISION=second\n");
  await expect
    .poll(() => health(shop.origin), { timeout: 10_000 })
    .toEqual({ ...before, revision: "second" });
  expect(await health(admin.origin)).toMatchObject({ name: "admin", revision: "first" });
  running[0].child.kill("SIGTERM");
  await once(running[0].child, "exit");
  await expect(fetch(shop.origin)).rejects.toThrow();
  await expect(fetch(`http://127.0.0.1:${before.port}/api/health`)).rejects.toThrow();
  expect(await health(admin.origin)).toMatchObject({ name: "admin", revision: "first" });
}, 30_000);

test("Portless keeps the frontend listener separate from a standalone API configured in env/server", async () => {
  const apiPort = await freePort();
  const api = await project({
    "src/server/index.ts":
      'import { startServer } from "@prinpo/stack/server"; await startServer(() => import("./app"));',
    "src/server/app.ts":
      'import { Elysia } from "@prinpo/stack/server"; export const app = new Elysia().get("/api/check", () => "standalone API");',
  });
  const uiPort = await freePort();
  const ui = await project({
    "src/index.html": "<html><head></head><body>standalone UI</body></html>",
    "src/routes/__root.tsx":
      'import { createRootRoute } from "@prinpo/stack/react"; export const Route = createRootRoute();',
    "env/server/.env.development": `PORT=${apiPort}\n`,
    "vite.config.ts": `import { stack } from "@prinpo/stack/vite";
      export default { plugins: [stack({api:true}), {
        name: "guard-against-self-proxy",
        configureServer(server) {
          server.middlewares.use((req,res,next) => {
            if (req.url === "/api/check" && req.headers.host === "127.0.0.1:${uiPort}") res.end("loop");
            else next();
          });
        },
      }], server: {port: 5173} };`,
  });
  const backend = launch(api, ["dev"], {
    PORTLESS_URL: "https://api.localhost",
    PORT: String(apiPort),
    HOST: "127.0.0.1",
  });
  const frontend = launch(ui, ["dev"], {
    PORTLESS_URL: "https://ui.localhost",
    PORT: String(uiPort),
    HOST: "127.0.0.1",
  });
  async function get(port: number, path: string) {
    return fetch(`http://127.0.0.1:${port}${path}`, { headers: { Host: "ui.localhost" } })
      .then((res) => res.text())
      .catch(() => backend.output() + frontend.output());
  }
  await expect.poll(() => get(apiPort, "/api/check"), { timeout: 10_000 }).toBe("standalone API");
  await expect.poll(() => get(uiPort, "/"), { timeout: 10_000 }).toContain("standalone UI");
  expect(await get(uiPort, "/api/check")).toBe("standalone API");
  expect(frontend.output()).toContain("https://ui.localhost");
  expect(backend.output()).toContain("https://api.localhost");
}, 25_000);

test("development shares fallback ports across Vite, the API and worker reloads", async () => {
  await using occupied = createServer();
  const requested = await listenOnTestPort(occupied);
  const cwd = await project({
    "src/index.html": "<html><head></head><body>Development</body></html>",
    "package.json": '{"type":"module"}',
    "src/routes/__root.tsx":
      'import { createRootRoute } from "@prinpo/stack/react"; export const Route = createRootRoute();',
    "vite.config.ts": `import { stack } from "@prinpo/stack/vite";
      export default { plugins: [stack({api:true})], server:{ host:"127.0.0.1", port:${requested} } };`,
    "src/server/index.ts":
      'import { startServer } from "@prinpo/stack/server"; await startServer(() => import("./app"));',
    "src/server/app.ts": `import { Elysia } from "@prinpo/stack/server";
      import { ENV } from "@prinpo/stack/env";
      export const app = new Elysia().get("/api/health", () => ({pid:process.pid, port:ENV.PORT, origin:ENV.APP_ORIGIN}));`,
    "src/server/worker.ts":
      'console.log("worker-port=" + process.env.PORT); setInterval(()=>{},1000);',
    "env/server/.env.development": `PORT=${requested}\n`,
  });
  const app = launch(cwd, ["dev"], {});
  await expect.poll(app.output, { timeout: 10000 }).toMatch(/Local:\s+http:\/\/127\.0\.0\.1:\d+/);
  const origin = app.output().match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+)/)![1];
  const health = () =>
    fetch(origin + "/api/health")
      .then((res) => res.json())
      .catch(() => undefined);
  await expect.poll(async () => (await health())?.origin ?? app.output()).toBe(origin);
  const before = await health();
  expect(before.port).toBeGreaterThan(requested);
  expect(Number(new URL(origin).port)).toBeGreaterThan(before.port);
  expect(app.output()).toContain("worker-port=" + before.port);
  await writeFile(
    join(cwd, "src/server/worker.ts"),
    'console.log("reloaded-port=" + process.env.PORT); setInterval(()=>{},1000);',
  );
  await expect.poll(app.output, { timeout: 10000 }).toContain("reloaded-port=" + before.port);
  await expect.poll(async () => (await health())?.port).toBe(before.port);
  expect((await health()).pid).not.toBe(before.pid);
}, 30_000);

test("development restarts frontend and backend on server env changes and cleans up both on termination", async () => {
  const backendPort = await freePort();
  const frontendPort = await freePort();
  const cwd = await project({
    "src/index.html": "<html><head></head><body>Development</body></html>",
    "package.json": '{"type":"module"}',
    "src/routes/__root.tsx":
      'import { createRootRoute } from "@prinpo/stack/react"; export const Route = createRootRoute();',
    "vite.config.ts": `import { defineConfig } from "vite-plus"; import { stack } from "@prinpo/stack/vite"; export default defineConfig({ plugins: [stack({ api: true }), { name: "fixture-pid", configureServer(server) { server.middlewares.use("/frontend-pid", (_, res) => { res.end(String(process.pid)); }); } }], server: { host: "127.0.0.1", port: ${frontendPort}, strictPort: true } });`,
    "src/server/index.ts":
      'import { startServer } from "@prinpo/stack/server"; await startServer(() => import("./app"));',
    "src/server/app.ts":
      'import { Elysia } from "@prinpo/stack/server"; import { ENV } from "@prinpo/stack/env"; export const app = new Elysia().get("/api/health", () => ({ pid: process.pid, origin: ENV.APP_ORIGIN, value: ENV.CLI_VALUE }));',
    "env/server/.env.schema":
      "# @redact=false @preventLeaks=false\n# ---\n# @public @dynamic\nCLI_VALUE=\n",
    "env/server/.env.development": `PORT=${backendPort}\nCLI_VALUE=first\n`,
  });
  const app = launch(cwd, ["dev"], {});
  const origin = `http://127.0.0.1:${frontendPort}`;
  async function health() {
    try {
      return await (await fetch(origin + "/api/health")).json();
    } catch {
      return null;
    }
  }
  await expect
    .poll(async () => (await health())?.value ?? app.output(), { timeout: 10_000 })
    .toBe("first");
  const before = await health();
  expect(before.origin).toBe(origin);
  expect(app.output()).toContain("[frontend]");
  expect(app.output()).toContain("[backend]");
  const frontendBefore = await (await fetch(origin + "/frontend-pid")).text();
  const nextPort = await freePort();
  await writeFile(join(cwd, "env/server/.env.development"), `PORT=${nextPort}\nCLI_VALUE=second\n`);
  await expect.poll(async () => (await health())?.value, { timeout: 10_000 }).toBe("second");
  expect((await health()).pid).not.toBe(before.pid);
  expect(app.output()).toMatch(
    /\[backend\]\s+\[stack\] env\/server\/\.env\.development changed, restarting servers\.\.\./,
  );
  expect(await (await fetch(origin + "/frontend-pid")).text()).not.toBe(frontendBefore);
  app.child.kill("SIGTERM");
  await once(app.child, "exit");
  await expect(fetch(origin)).rejects.toThrow();
  await expect(fetch(`http://127.0.0.1:${nextPort}/api/health`)).rejects.toThrow();
}, 45_000);

test("frontend builds validate client schemas even when native Vite configuration omits env plugins", async () => {
  const cwd = await project({
    "src/index.html": "<html><head></head><body>Frontend</body></html>",
    "env/client/.env.schema":
      "# @defaultSensitive=true\n# ---\nCLI_SECRET=exec(`printf exposed > resolver-ran; printf secret`)\n",
  });
  const result = run(cwd, ["build"]);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("sensitive item CLI_SECRET");
  await expect(readFile(join(cwd, "resolver-ran"))).rejects.toThrow();
  await expect(readFile(join(cwd, "dist/manifest.json"))).rejects.toThrow();
});

test("client inspection rejects secrets before executing their value resolvers", async () => {
  const cwd = await project({
    "env/client/.env.schema":
      "# @defaultSensitive=true\n# ---\nCLI_SECRET=exec(`printf exposed > resolver-ran; printf secret`)\n",
  });
  const result = run(cwd, ["env", "load", "--client", "--agent"]);
  expect(result.status).not.toBe(0);
  await expect(readFile(join(cwd, "resolver-ran"))).rejects.toThrow();
});

test("codegen skips missing optional schemas but fails explicit missing selections without resolving values", async () => {
  const cwd = await project({
    "env/client/.env.schema":
      "# @redact=false @preventLeaks=false\n# @generateTsTypes(path=../../src/env-gen/client.ts,exposeEnv=local,icons=false)\n# ---\n# @public @dynamic @required\nCLI_PUBLIC=exec(`printf resolved > resolver-ran; printf value`)\n",
  });
  const result = run(cwd, ["env", "codegen"]);
  expect(result.status, result.stderr).toBe(0);
  expect(await readFile(join(cwd, "src/env-gen/client.ts"), "utf8")).toContain("CLI_PUBLIC");
  await expect(readFile(join(cwd, "resolver-ran"))).rejects.toThrow();
  const missing = run(cwd, ["env", "codegen", "--server"]);
  expect(missing.status).not.toBe(0);
  expect(missing.stderr).toContain("Selected schema does not exist: env/server");
});

test("explicit log directories bypass even malformed environment schemas", async () => {
  const cwd = await project({
    "env/server/.env.schema": "# @import(./does-not-exist)\n# ---\n",
    "saved/2026-10-31.jsonl": "",
  });
  const result = run(cwd, ["logs", "--dir", "saved", "--json"]);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ count: 0, events: [] });
});

test("env run preserves child help arguments and native exit statuses", async () => {
  const cwd = await project({
    "command.ts":
      "console.log(JSON.stringify({ host: process.env.HOST, args: process.argv.slice(2) })); process.exit(7);",
  });
  const result = run(cwd, ["env", "run", "--", "bun", "--no-env-file", "command.ts", "--help"]);
  expect(result.status, result.stdout + result.stderr).toBe(7);
  expect(JSON.parse(result.stdout.trim())).toMatchObject({ host: "127.0.0.1", args: ["--help"] });
});

test("doctor returns structured reasons and a failing status when neither entry exists", async () => {
  const cwd = await project();
  const result = run(cwd, ["doctor", "--json"]);
  expect(result.status).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({
    frontend: { enabled: false },
    backend: { enabled: false },
  });
});

test("server codegen includes Stack settings and stays stable across builds", async () => {
  const cwd = await project({
    "src/server/index.ts": 'console.log("backend");',
    "env/server/.env.schema":
      "# @redact=false @preventLeaks=false\n# @generateTsTypes(path=../../src/env-gen/server.ts,exposeEnv=local,icons=false)\n# ---\n# @public\nAPP_NAME=fixture\n",
  });
  const generated = run(cwd, ["env", "codegen", "--server"]);
  expect(generated.status, generated.stderr).toBe(0);
  const before = await readFile(join(cwd, "src/env-gen/server.ts"), "utf8");
  expect(before).toContain("APP_ENV: string");
  expect(before).toContain("HOST: string");
  expect(before).not.toMatch(/^[ \t]+$/m);
  const built = run(cwd, ["build"]);
  expect(built.status, built.stderr).toBe(0);
  expect(await readFile(join(cwd, "src/env-gen/server.ts"), "utf8")).toBe(before);
});

test("command help includes Stack selectors and native options without loading schemas", async () => {
  const cwd = await project({ "env/server/.env.schema": "# @import(./missing)\n# ---\n" });
  const result = run(cwd, ["env", "load", "--help"]);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("--client");
  expect(result.stdout).toContain("--agent");
  expect(run(cwd, ["doctor", "--help"]).status).toBe(0);
});

test("unknown root options fail instead of silently succeeding", async () => {
  const result = run(await project(), ["--unknown"]);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Unknown");
});

test("an unexpected frontend exit fails development and stops the backend watcher", async () => {
  const backendPort = await freePort();
  const frontendPort = await freePort();
  const cwd = await project({
    "src/index.html": "<html><head></head><body>Fixture</body></html>",
    "src/server/index.ts": `Bun.serve({ hostname: "127.0.0.1", port: ${backendPort}, fetch: () => new Response("backend") }); console.log("BACKEND_READY");`,
    "vite.config.ts": `export default { plugins: [{ name: "fixture-exit", configureServer() { setTimeout(() => process.exit(9), 300); } }], server: { host: "127.0.0.1", port: ${frontendPort} } };`,
  });
  const app = launch(cwd, ["dev"], {});
  const [status] = await once(app.child, "exit");
  expect(status, app.output()).toBe(9);
  expect(app.output()).toContain("BACKEND_READY");
  await expect(fetch(`http://127.0.0.1:${backendPort}`)).rejects.toThrow();
  await expect(fetch(`http://127.0.0.1:${frontendPort}`)).rejects.toThrow();
}, 20_000);

test("explicit startup selection discards incompatible inherited snapshots while preserving genuine overrides", async () => {
  const cwd = await project({
    "src/server/index.ts":
      'const { loadServerEnv } = await import("@prinpo/stack/env/server"); const config = await loadServerEnv(); const { ENV } = await import("@prinpo/stack/env"); console.log(JSON.stringify({ mode: config.mode, profile: config.profile, value: ENV.CLI_VALUE, override: ENV.CLI_OVERRIDE }));',
    "env/server/.env.schema":
      "# @redact=false @preventLeaks=false\n# ---\n# @public @dynamic\nCLI_VALUE=\n# @public @dynamic\nCLI_OVERRIDE=\n",
    "env/server/.env.development":
      "CLI_VALUE=development-value\nCLI_OVERRIDE=development-default\n",
    "env/server/.env.staging": "CLI_VALUE=staging-value\nCLI_OVERRIDE=staging-default\n",
  });
  expect(run(cwd, ["build"]).status).toBe(0);
  const result = run(
    cwd,
    [
      "env",
      "run",
      "--env",
      "development",
      "--",
      "bun",
      "--no-env-file",
      cli,
      "start",
      "--env",
      "staging",
    ],
    { CLI_OVERRIDE: "caller-value" },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout.trim())).toEqual({
    mode: "production",
    profile: "staging",
    value: "staging-value",
    override: "caller-value",
  });
});

test("startup rejects directories in place of advertised build artifacts with rebuild instructions", async () => {
  const cwd = await project({
    "dist/manifest.json":
      '{"version":3,"backend":true,"frontend":false,"worker":false,"database":false,"config":{}}',
  });
  await mkdir(join(cwd, "dist/server/index.js"), { recursive: true });
  const result = run(cwd, ["start"]);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain(
    "Build artifact missing or invalid: dist/server/index.js. Run stack build.",
  );
});

test.each([
  [2, {}, "version"],
  [3, { database: "unrecognized" }, "config.database"],
])(
  "start rejects manifest version %s or its invalid lifecycle policy",
  async (version, config, field) => {
    const cwd = await project({
      "dist/manifest.json": JSON.stringify({
        version,
        config,
        backend: true,
        frontend: false,
        worker: false,
        database: false,
      }),
    });
    const result = run(cwd, ["start"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Invalid build manifest. Run stack build");
    expect(result.stderr).toContain(field);
  },
);

test("development labels complete output lines on their original streams, including final fragments", async () => {
  const port = await freePort();
  const cwd = await project({
    "src/server/index.ts": `Bun.serve({ port: ${port}, fetch: () => new Response("ok") }); process.stdout.write("split "); setTimeout(() => { process.stdout.write("message\\nfinal fragment"); process.stderr.write("warning\\n"); }, 25);`,
  });
  const app = launch(cwd, ["dev"], {});
  let stdout = "";
  let stderr = "";
  app.child.stdout?.on("data", (chunk) => {
    stdout += chunk;
  });
  app.child.stderr?.on("data", (chunk) => {
    stderr += chunk;
  });
  await expect.poll(() => stdout, { timeout: 5000 }).toContain("split message");
  app.child.kill("SIGTERM");
  await once(app.child, "close");
  expect(stdout).toMatch(/\[backend\]\s+split message\n/);
  expect(stdout).toMatch(/\[backend\]\s+final fragment\n/);
  expect(stderr).toMatch(/\[backend\]\s+warning\n/);
  expect(stdout).not.toContain("warning");
});

test("successful builds summarize the enabled area with measured artifact size, timings, and Stack version", async () => {
  const cwd = await project({ "src/server/index.ts": 'console.log("backend");' });
  const result = run(cwd, ["build"]);
  expect(result.status, result.stderr).toBe(0);
  const bytes = (
    await Promise.all(
      ["index.js", "src/server/index.ts"].map((file) => readFile(join(cwd, "dist/server", file))),
    )
  ).reduce((total, file) => total + file.byteLength, 0);
  expect(result.stdout).toContain("Build complete");
  expect(result.stdout).toContain(`Stack v${version}`);
  expect(result.stdout).toMatch(
    new RegExp(`Backend\\s+${bytes} B\\s+\\d+(?:\\.\\d+)? (?:ms|s)\\s+dist/server`),
  );
  expect(result.stdout).not.toContain("Frontend");
  expect(result.stdout).toMatch(/Total\s+\d+(?:\.\d+)? B\s+\d+(?:\.\d+)? (?:ms|s)/);
});

test("build packages only the local modules and assets loaded by the HTTP and worker entries", async () => {
  const cwd = await project({
    "src/server/index.ts": `if (process.env.NODE_ENV === "production") await import("./lazy");
      else await import("./dev");
      console.log((await import("../shared")).value);`,
    "src/server/dev.ts": "throw new Error()",
    "src/server/lazy.ts": "export const unused = true;",
    "src/shared.ts": 'export { value } from "../outside";',
    "outside.ts": 'export const value = "shared";',
    "src/server/worker.ts":
      'import text from "./data.txt" with { type: "text" }; console.log(text);',
    "src/server/data.txt": "worker asset",
    "src/server/unused.ts": "throw new Error()",
    "src/server/index.test.ts": "throw new Error()",
    "src/components/button.tsx": "export const Button = () => null;",
    "src/public/logo.svg": "<svg/>",
  });
  const result = run(cwd, ["build"]);
  expect(result.status, result.stderr).toBe(0);
  expect((await readdir(join(cwd, "dist/server/src"), { recursive: true })).sort()).toEqual([
    "server",
    "server/data.txt",
    "server/index.ts",
    "server/lazy.ts",
    "server/worker.ts",
    "shared.ts",
  ]);
  await rm(join(cwd, "src"), { recursive: true });
  await rm(join(cwd, "outside.ts"));
  for (const [command, output] of [
    ["start", "shared"],
    ["worker", "worker asset"],
  ]) {
    const started = run(cwd, [command]);
    expect(started.status, started.stderr).toBe(0);
    expect(started.stdout).toContain(output);
  }
});

test("worker-only project detection and invalid processor build diagnostics", async () => {
  const cwd = await project({ "src/server/worker.ts": "console.log('worker-only')" });
  const doctor = run(cwd, ["doctor", "--json"]);
  expect(doctor.status).toBe(0);
  expect(JSON.parse(doctor.stdout).worker.enabled).toBe(true);
  expect(run(cwd, ["build"]).status).toBe(0);
  expect(run(cwd, ["start"]).stderr).toContain("Run stack worker");
  await writeFile(join(cwd, "src/server/worker.ts"), "import './bad-queue'");
  await writeFile(join(cwd, "src/server/bad-queue.ts"), "export default (");
  const invalid = run(cwd, ["build"]);
  expect(invalid.status).toBe(1);
  expect(invalid.stderr).toContain("bad-queue.ts");
});

test("build names a relative runtime dependency outside the application", async () => {
  const root = await project({
    "shared.ts": "export const value=42;",
    "app/src/server/worker.ts": "import {value} from '../../../shared';console.log(value);",
  });
  const result = run(join(root, "app"), ["build"]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("shared.ts");
  await expect(readFile(join(root, "app/dist/manifest.json"))).rejects.toThrow();
});

test("workspace doctor explains healthy apps, development settings and shared packages", async () => {
  const root = await project({
    "package.json": '{"workspaces":["apps/*","packages/*"]}',
    "apps/shop/package.json": JSON.stringify({
      name: "shop",
      scripts: { dev: "portless --name storefront stack dev" },
      dependencies: { "@prinpo/stack": version, ui: "workspace:*" },
    }),
    "apps/shop/bunfig.toml": "env = false",
    "apps/shop/src/index.html": "",
    "apps/shop/src/server/index.ts": "",
    "apps/shop/src/server/worker.ts": "",
    "apps/shop/drizzle.config.ts": "",
    "apps/shop/migrations/initial/migration.sql": "",
    "apps/shop/docker-compose.dev.yml": "",
    "packages/ui/package.json": '{"name":"ui","dependencies":{"theme":"workspace:*"}}',
    "packages/theme/package.json": '{"name":"theme"}',
    "packages/tools/package.json": '{"name":"tools"}',
  });
  const result = run(join(root, "apps/shop"), ["doctor", "--workspace"]);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr.trim()).toBe(`Prinpo Stack v${version} · doctor --workspace`);
  expect(result.stdout).toContain("✓ All checks passed");
  expect(result.stdout).toContain("1 Stack app · 2 shared packages · 1 other member");
  expect(result.stdout).toContain("✓ shop  apps/shop");
  expect(result.stdout).toContain("Frontend + Backend + Worker · Portless name: storefront");
  expect(result.stdout).toContain("Drizzle (1 migration) · Dev Compose");
  expect(result.stdout).toContain("✓ theme  packages/theme\n    Used by shop");
  expect(result.stdout).toContain("✓ ui  packages/ui\n    Used by shop");
  expect(result.stdout).toContain("Package names and links · bunfig.toml · 1 Portless name");
  expect(result.stdout).toContain("Compatible: --frontend, --backend, --fullstack");
  expect(result.stdout).not.toContain("\x1b");
  const json = run(root, ["doctor", "--workspace", "--json"]);
  expect(json.stderr).toBe("");
  expect(JSON.parse(json.stdout)).toEqual({
    applications: [
      {
        name: "shop",
        path: "apps/shop",
        portless: "storefront",
        report: expect.any(Object),
        dependencyIssues: [],
      },
    ],
    packages: ["theme", "ui"],
    starterIssues: { frontend: [], backend: [], fullstack: [] },
    issues: [],
  });
});

test("workspace doctor reports application failures with their local remedies", async () => {
  const root = await project({
    "package.json": '{"workspaces":["apps/*"]}',
    "apps/api/package.json": JSON.stringify({
      name: "api",
      dependencies: { "@prinpo/stack": version },
    }),
    "apps/api/src/server/index.ts": "",
    "apps/api/bunfig.toml": "env = false",
    "apps/api/drizzle.config.ts": "",
    "apps/api/stack.config.ts": 'export default {scripts:{dev:{pre:"prepare:dev"}}}',
    "apps/invalid/package.json": JSON.stringify({
      name: "invalid",
      dependencies: { "@prinpo/stack": version },
    }),
    "apps/invalid/bunfig.toml": "env = false",
    "apps/invalid/stack.config.ts": 'throw new Error("broken config")',
  });
  const result = run(root, ["doctor", "--workspace"]);
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("! api  apps/api");
  expect(result.stdout).toContain("! invalid  apps/invalid");
  expect(result.stderr).toContain("! apps/api");
  expect(result.stderr).toContain("Run stack db generate");
  expect(result.stderr).toContain("prepare:dev is missing from package.json scripts");
  expect(result.stderr).toContain("! apps/invalid");
  expect(result.stderr).toContain("broken config");
});

test("workspace doctor groups repeated version conflicts across apps, packages and starters", async () => {
  const manifest = JSON.stringify({
    dependencies: { "@prinpo/stack": version, typescript: "catalog:" },
  });
  const root = await project({
    "package.json": '{"workspaces":["apps/*","packages/*"],"catalog":{"typescript":"5.0.0"}}',
    "apps/api/package.json": manifest,
    "apps/api/bunfig.toml": "env = false",
    "apps/api/src/server/index.ts": "",
    "apps/ui/package.json": manifest,
    "apps/ui/bunfig.toml": "env = false",
    "apps/ui/src/index.html": "",
    "packages/lib/package.json": manifest,
  });
  const result = run(root, ["doctor", "--workspace"]);
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("! 1 dependency conflict");
  expect(result.stdout).toContain("! packages/lib · 1 version conflict");
  expect(result.stderr.match(/! typescript/g)).toHaveLength(1);
  expect(result.stderr).toContain(`found 5.0.0 · expected ${devDependencies.typescript}`);
  expect(result.stderr).toContain("Both apps, packages/lib · All starters");
  expect(JSON.parse(run(root, ["doctor", "--workspace", "--json"]).stdout).issues).toHaveLength(4);
});

test("workspace doctor distinguishes apps and shared packages and reports conflicting names", async () => {
  const root = await project({
    "package.json": '{"workspaces":["apps/*","packages/*"]}',
    "apps/api/package.json":
      '{"name":"api","dependencies":{"@prinpo/stack":"catalog:","lib":"workspace:*"},"scripts":{"dev":"portless api stack dev"}}',
    "apps/api/src/server/index.ts": "",
    "apps/api/bunfig.toml": "env = false",
    "apps/ui/package.json":
      '{"name":"ui","dependencies":{"@prinpo/stack":"catalog:"},"scripts":{"dev":"portless --name api stack dev"}}',
    "apps/ui/src/index.html": "",
    "packages/lib/package.json": '{"name":"lib","dependencies":{"@prinpo/stack":"catalog:"}}',
    "apps/unrelated/package.json": '{"name":"other"}',
  });
  const result = run(root, ["doctor", "--workspace", "--json"]);
  expect(result.status).toBe(1);
  const report = JSON.parse(result.stdout);
  expect(report.applications.map((app: { name: string }) => app.name)).toEqual(["api", "ui"]);
  expect(report.packages).toContain("lib");
  expect(report.issues.join(" ")).toMatch(/duplicate portless/i);
  expect(report.issues.join(" ")).toContain("bunfig.toml");
});

test("development reloads backend and worker for transitive workspace edits only", async () => {
  const root = await project({
    "package.json": '{"workspaces":["apps/*","packages/*"]}',
    "apps/shop/package.json":
      '{"name":"shop","dependencies":{"contract":"workspace:*","ui":"workspace:*"}}',
    "apps/shop/src/server/index.ts":
      'import {value} from "contract"; console.log("backend-"+value); setInterval(()=>{},1000)',
    "apps/shop/src/server/worker.ts":
      'import {value} from "contract"; console.log("worker-"+value); setInterval(()=>{},1000)',
    "packages/contract/package.json":
      '{"name":"contract","exports":"./index.ts","dependencies":{"shared":"workspace:*"}}',
    "packages/contract/index.ts": 'export {value} from "shared"',
    "packages/shared/package.json": '{"name":"shared","exports":"./index.ts"}',
    "packages/shared/index.ts": 'export const value="one"',
    "packages/ui/package.json": '{"name":"ui"}',
    "packages/ui/index.ts": "export const ui=1",
  });
  await mkdir(join(root, "node_modules"));
  for (const name of ["contract", "shared", "ui"])
    await symlink("../packages/" + name, join(root, "node_modules", name));
  const app = launch(join(root, "apps/shop"), ["dev"], {});
  await expect.poll(app.output).toContain("worker-one");
  await writeFile(join(root, "packages/ui/index.ts"), "export const ui=2");
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(app.output()).not.toContain("restarting");
  await writeFile(join(root, "packages/shared/index.ts"), 'export const value="two"');
  await expect.poll(app.output, { timeout: 3000 }).toContain("worker-two");
  await expect.poll(app.output).toContain("backend-two");
}, 15000);

test("standalone build runs after relocation with workspace dependencies and no dotenv values", async () => {
  const root = await project({
    "package.json": '{"workspaces":["apps/*","packages/*"]}',
    "apps/api/package.json":
      '{"name":"api","dependencies":{"@prinpo/stack":"catalog:","lib":"workspace:*"}}',
    "apps/api/src/server/index.ts": `import { value } from "lib";
      import {Elysia} from "@prinpo/stack/server";
      import {loadServerEnv} from "@prinpo/stack/env/server";
      new Elysia();
      await loadServerEnv();
      const { ENV } = await import("../env-gen/server");
      console.log(value, ENV.NODE_ENV, ENV.APP_ORIGIN);`,
    "apps/api/env/server/.env.schema":
      "# @generateTsTypes(path=../../src/env-gen/server.ts, exposeEnv=local, icons=false)\n# ---\n# @dynamic @optional\nPRIVATE_TOKEN=\n",
    "apps/api/env/server/.env.production": "PRIVATE_TOKEN=private",
    "apps/api/src/unused.ts": "throw new Error()",
    "packages/lib/package.json":
      '{"name":"lib","exports":"./runtime/index.ts","peerDependencies":{"helper":"*"}}',
    "packages/lib/runtime/index.ts":
      'import {sql} from "@prinpo/stack/database"; if (!sql) throw new Error(); export {value} from "helper"',
    "packages/lib/runtime/.env.local": "SECRET=private",
    "packages/helper/package.json": '{"name":"helper","main":"./index.ts"}',
    "packages/helper/index.ts": 'export const value="relocated"',
  });
  const dir = join(root, "apps/api");
  await mkdir(join(root, "node_modules"));
  await symlink("../packages/lib", join(root, "node_modules/lib"));
  await symlink("../packages/helper", join(root, "node_modules/helper"));
  const build = run(dir, ["build", "--standalone"]);
  expect(build.status, build.stderr).toBe(0);
  const target = await mkdtemp(join(tmpdir(), "stack-deploy-"));
  directories.push(target);
  await cp(join(dir, "dist/standalone"), target, { recursive: true, verbatimSymlinks: true });
  await rm(root, { recursive: true, force: true });
  const inventory = await Bun.file(join(target, ".stack-inventory.json")).json();
  expect(inventory.files).toContain("env/server/.env.schema");
  expect(inventory.files).not.toContain("env/server/.env.production");
  expect(inventory.files).not.toContainEqual(expect.stringContaining("node_modules/"));
  const lib = await realpath(join(target, "node_modules/lib"));
  const helper = await realpath(join(lib, "node_modules/helper"));
  expect(inventory.workspaces.map((path: string) => join(target, path))).toEqual(
    [lib, helper].sort(),
  );
  await expect(readFile(join(target, "node_modules/lib/runtime/.env.local"))).rejects.toThrow();
  await expect(readFile(join(target, "env/server/.env.production"))).rejects.toThrow();
  for (const path of [
    "src",
    "dist/server/src/unused.ts",
    "node_modules/@prinpo/stack/src/cli/jobs-dashboard",
    "node_modules/@prinpo/stack/node_modules/@tanstack/router-plugin",
    "node_modules/@prinpo/stack/node_modules/drizzle-kit",
    "node_modules/@prinpo/stack/node_modules/bullmq",
    "node_modules/@prinpo/stack/node_modules/better-auth",
    "node_modules/@prinpo/stack/node_modules/@tanstack/react-router",
  ]) {
    await expect(lstat(join(target, path))).rejects.toMatchObject({ code: "ENOENT" });
  }
  const result = spawnSync("bun", ["run", "start"], {
    cwd: target,
    encoding: "utf8",
    env: cliEnvironment({ APP_ORIGIN: "https://relocated.example" }),
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("relocated production https://relocated.example");
}, 60000);

test("standalone traces production imports after build scripts and measures the copied files once", async () => {
  const cwd = await project({
    "package.json": JSON.stringify({
      dependencies: { "@prinpo/stack": version, zod: dependencies.zod },
      scripts: {
        assets: "cp -r assets dist/server/ && cp assets/plugin.ts dist/server/src/server/plugin.ts",
      },
    }),
    "stack.config.ts": 'export default { scripts: { build: { post: "assets" } } };',
    "assets/data.txt": "x".repeat(20000),
    "assets/plugin.ts": 'export { eq } from "@prinpo/stack/database";',
    "src/server/plugin.ts": "export const eq = null",
    "src/server/index.ts": `if (process.env.NODE_ENV === "production") {
      const { Elysia } = await import("@prinpo/stack/server");
      const { eq } = await import("./plugin");
      console.log(new Elysia().routes.length, typeof eq);
    }`,
  });
  const result = run(cwd, ["build", "--standalone"]);
  expect(result.status, result.stderr).toBe(0);
  const target = await mkdtemp(join(tmpdir(), "stack-assets-"));
  directories.push(target);
  await cp(join(cwd, "dist/standalone"), target, { recursive: true, verbatimSymlinks: true });
  let bytes = 0;
  for (const file of new Bun.Glob("**/*").scanSync({
    cwd: target,
    dot: true,
    onlyFiles: true,
    followSymlinks: false,
  }))
    bytes += Bun.file(join(target, file)).size;
  expect(result.stdout).toContain(`(${bytes} bytes)`);
  expect(bytes).toBeLessThan(24_000_000);
  const inventory = await Bun.file(join(target, ".stack-inventory.json")).json();
  expect(inventory.files).toContain("dist/server/assets/data.txt");
  expect(result.stdout).toMatch(/Backend\s+20\.\d+ kB/);
  // A package shared with the application keeps even its source and types.
  await lstat(join(target, "node_modules/zod/src/index.ts"));
  const launched = run(target, ["start"], {}, join(target, "node_modules/.bin/stack"));
  expect(launched.status, launched.stderr).toBe(0);
  expect(launched.stdout).toContain("0 function");
}, 60000);

test("standalone traces entry hooks, extra dependencies and assets without development metadata", async () => {
  const cwd = await project({
    "package.json": JSON.stringify({
      dependencies: { "@prinpo/stack": version },
      devDependencies: { "@babel/parser": dependencies["@babel/parser"] },
      patchedDependencies: { "example@1": "patches/example.patch" },
      devEngines: { packageManager: { name: "bun", version: Bun.version } },
      scripts: {
        dev: "stack dev",
        build: "stack build",
        check: "bun --bun vp check",
        fmt: "bun --bun vp fmt",
        "jobs:dashboard": "stack jobs dashboard",
        "storage:check": "bun src/operator/storage.ts",
        prestart: "stack run audit",
        "prepare:worker": "stack run audit",
      },
    }),
    "stack.config.ts": `export default {
      standalone: {
        entries: { "storage:check": "src/operator/storage.ts", audit: "src/operator/audit.ts" },
        dependencies: ["@babel/parser"],
        assets: ["prompts/**/*.txt"]
      },
      scripts: { start: { pre: "storage:check" }, worker: { pre: "prepare:worker" } }
    };`,
    "src/operator/storage.ts":
      'import { eq } from "@prinpo/stack/database"; console.log("storage", typeof eq);',
    "src/operator/audit.ts":
      'import { parse } from "@babel/parser"; console.log("audit", parse("true").type);',
    "prompts/private/message.txt": "private",
    "src/server/index.ts": 'console.log("http");',
    "src/server/worker.ts": 'console.log("worker");',
  });
  const build = run(cwd, ["build", "--standalone", "--strict-tracing", "--json"]);
  expect(build.status, build.stderr).toBe(0);
  const report = JSON.parse(build.stdout).standalone;
  expect(report.fallbacks).toEqual([]);
  expect(report.traceMs).toBeGreaterThan(0);
  expect(report.copyMs).toBeGreaterThan(0);
  const target = await mkdtemp(join(tmpdir(), "stack-entries-"));
  directories.push(target);
  await cp(join(cwd, "dist/standalone"), target, { recursive: true, verbatimSymlinks: true });
  const deployment = await Bun.file(join(target, "package.json")).json();
  for (const key of ["devDependencies", "devEngines", "patchedDependencies"])
    expect(deployment).not.toHaveProperty(key);
  expect(deployment.scripts).toEqual({
    start: "stack start",
    worker: "stack worker",
    prestart: "stack run audit",
    "prepare:worker": "stack run audit",
  });
  const inventory = await Bun.file(join(target, ".stack-inventory.json")).json();
  expect(inventory.files).toEqual(
    expect.arrayContaining([
      "dist/manifest.json",
      "dist/server/src/operator/storage.ts",
      "dist/server/src/operator/audit.ts",
      "dist/server/prompts/private/message.txt",
    ]),
  );
  await expect(
    lstat(join(target, "node_modules/@prinpo/stack/node_modules/better-auth")),
  ).rejects.toMatchObject({ code: "ENOENT" });
  for (const [command, output] of [
    ["start", "audit File\nstorage function\nhttp"],
    ["worker", "audit File\nworker"],
  ]) {
    const launched = spawnSync("bun", ["run", command], {
      cwd: target,
      encoding: "utf8",
      env: cliEnvironment(),
      timeout: 10000,
    });
    expect(launched.status, launched.stderr).toBe(0);
    expect(launched.stdout).toContain(output);
  }
}, 60000);

test("standalone rejects missing startup inputs and reports every opaque hook in strict mode", async () => {
  const cwd = await project({
    "src/server/index.ts": "",
    "src/operator/audit.ts": "",
    "stack.config.ts": `export default {
      standalone: { entries: { audit: "src/operator/audit.ts" } },
      scripts: { start: { pre: "prepare:http" } }
    };`,
  });
  for (const [command, reason] of [
    ['bun run "./src/operator/storage.ts"', "src/operator/storage.ts"],
    ["stack run missing", "standalone.entries"],
    ["stack run audit && echo ok", "postworker"],
  ]) {
    await writeFiles(cwd, {
      "package.json": JSON.stringify({
        dependencies: { "@prinpo/stack": version },
        scripts: { "prepare:http": command, postworker: "echo finished" },
      }),
    });
    const result = run(cwd, ["build", "--standalone", "--strict-tracing"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("prepare:http");
    expect(result.stderr).toContain(reason);
    await expect(lstat(join(cwd, "dist/manifest.json"))).rejects.toMatchObject({ code: "ENOENT" });
  }
  await writeFile(
    join(cwd, "stack.config.ts"),
    'export default { standalone: { dependencies: ["missing-production-package"] } };',
  );
  const missing = run(cwd, ["build", "--standalone"]);
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain("missing-production-package");
}, 30000);

test.each(["computed", "script", "explicit", "hooks", "alias"])(
  "standalone retains indirect Stack imports with %s loading",
  async (mode) => {
    const cwd = await mkdtemp(join(tmpdir(), "stack-indirect-build-"));
    directories.push(cwd);
    await mkdir(join(cwd, "node_modules/@prinpo"), { recursive: true });
    await symlink(stackRoot, join(cwd, "node_modules/@prinpo/stack"));
    if (mode === "alias") await symlink("@prinpo/stack", join(cwd, "node_modules/alias"));
    const check = `bun -e 'import { eq } from "@prinpo/stack/database"; console.log(typeof eq)'`;
    await writeFiles(cwd, {
      "package.json": JSON.stringify({
        dependencies: {
          "@prinpo/stack": version,
          ...(mode === "alias" && { alias: "npm:@prinpo/stack@" + version }),
        },
        scripts: {
          check,
          ...(mode === "hooks" && {
            prestart: check,
            poststart: check,
            preworker: check,
            postworker: check,
          }),
        },
      }),
      "stack.config.ts":
        mode === "script"
          ? 'export default { scripts: { start: { pre: "check" } } }'
          : "export default {}",
      "src/server/index.ts":
        mode === "computed"
          ? "const {eq}=await import(process.env.CLI_BLOCK!); console.log(typeof eq)"
          : mode === "alias"
            ? 'import {eq} from "alias/database"; console.log(typeof eq)'
            : 'console.log("launched")',
      "src/server/worker.ts": 'console.log("launched")',
    });
    const result = run(cwd, ["build", mode === "explicit" ? "--standalone-full" : "--standalone"]);
    expect(result.status, result.stderr).toBe(0);
    const target = await mkdtemp(join(tmpdir(), "stack-indirect-"));
    directories.push(target);
    await rename(join(cwd, "dist/standalone"), target);
    for (const command of mode === "hooks"
      ? ["start", "worker"]
      : [mode === "explicit" ? "check" : "start"]) {
      const launched = spawnSync("bun", ["run", command], {
        cwd: target,
        encoding: "utf8",
        env: cliEnvironment({ CLI_BLOCK: "@prinpo/stack/database" }),
      });
      expect(launched.status, launched.stderr).toBe(0);
      expect(launched.stdout).toContain(
        mode === "hooks" ? "function\nlaunched\nfunction" : "function",
      );
    }
    await lstat(join(target, "node_modules/@prinpo/stack/node_modules/zod/src/index.ts"));
    if (mode === "computed")
      expect(result.stderr).toContain("keeping all Stack runtime dependencies");
    if (mode === "script") expect(result.stderr).toContain('startup script "check"');
    if (mode === "hooks")
      for (const name of ["prestart", "poststart", "preworker", "postworker"])
        expect(result.stderr).toContain(`startup script "${name}"`);
    if (mode === "explicit")
      expect(result.stderr).not.toContain("keeping all Stack runtime dependencies");
  },
  60000,
);

test("standalone traces import assignments and query-suffixed dynamic imports", async () => {
  const cwd = await project({
    "package.json": JSON.stringify({ dependencies: { "@prinpo/stack": version } }),
    "src/server/index.ts": `import db = require("@prinpo/stack/database");
      const { Elysia } = await import("@prinpo/stack/server?instance");
      console.log(typeof db.eq, typeof Elysia);`,
  });
  const result = run(cwd, ["build", "--standalone"]);
  expect(result.status, result.stderr).toBe(0);
  const target = await mkdtemp(join(tmpdir(), "stack-imports-"));
  directories.push(target);
  await cp(join(cwd, "dist/standalone"), target, { recursive: true, verbatimSymlinks: true });
  await expect(
    lstat(join(target, "node_modules/@prinpo/stack/node_modules/bullmq")),
  ).rejects.toMatchObject({ code: "ENOENT" });
  const launched = run(target, ["start"], {}, join(target, "node_modules/.bin/stack"));
  expect(launched.status, launched.stderr).toBe(0);
  expect(launched.stdout).toContain("function function");
}, 60000);

test("standalone keeps managed migrations, auth, a worker and application tools within budget", async () => {
  const cwd = await project({
    "package.json": JSON.stringify({
      dependencies: { "@prinpo/stack": version, "@babel/parser": dependencies["@babel/parser"] },
    }),
    "drizzle.config.ts": `import { defineConfig } from "@prinpo/stack/database";
      export default defineConfig({ dialect: "sqlite", dbCredentials: { url: "sqlite://app.sqlite" } });`,
    "migrations/20261105000000_initial/migration.sql": "CREATE TABLE messages (id INTEGER);",
    "src/server/worker.ts":
      'import { startJobsWorker } from "@prinpo/stack/jobs"; console.log(typeof startJobsWorker);',
    "src/index.html": "<html><head></head><body>built</body></html>",
    "src/server/index.ts": `import { startServer } from "@prinpo/stack/server";
      import { betterAuth } from "@prinpo/stack/auth";
      import { openapi } from "@prinpo/stack/openapi";
      if (!betterAuth || !openapi()) throw new Error("Missing runtime exports");
      import { Database } from "bun:sqlite";
      import { parse } from "@babel/parser";
      await startServer(async () => {
        parse("const value = 1");
        new Database("app.sqlite").query("SELECT id FROM messages").all();
        console.log("migration verified");
        process.exit(0);
      });`,
  });
  const build = run(cwd, ["build", "--standalone"]);
  expect(build.status, build.stderr).toBe(0);
  expect(build.stdout).toMatch(/Database\s+.*dist\/database/);
  expect(Number(/Standalone\s+.*?\((\d+) bytes\)/.exec(build.stdout)?.[1])).toBeLessThan(
    55_000_000,
  );
  const target = await mkdtemp(join(tmpdir(), "stack-migrations-"));
  directories.push(target);
  await cp(join(cwd, "dist/standalone"), target, { recursive: true, verbatimSymlinks: true });
  const inventory = await Bun.file(join(target, ".stack-inventory.json")).json();
  expect(inventory.files).toContain("dist/client/index.html");
  expect(inventory.files).toContain(
    "dist/database/migrations/20261105000000_initial/migration.sql",
  );
  const result = run(
    target,
    ["start"],
    { PORT: String(await freePort()) },
    join(target, "node_modules/.bin/stack"),
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("migration verified");
  const worker = run(target, ["worker"], {}, join(target, "node_modules/.bin/stack"));
  expect(worker.status, worker.stderr).toBe(0);
  expect(worker.stdout).toContain("function");
}, 60000);

test("workspace doctor permits shared preferences and flags conflicting strict Vite ports", async () => {
  const root = await project({
    "package.json": JSON.stringify({
      workspaces: { packages: ["apps/*", "!apps/skip"], catalog: { "@prinpo/stack": version } },
    }),
    "apps/one/package.json":
      '{"name":"one","dependencies":{"@prinpo/stack":"catalog:"},"scripts":{"dev":"stack dev"}}',
    "apps/one/src/server/index.ts": "",
    "apps/one/env/server/.env.schema": "TOKEN=exec(`touch resolved`)\n",
    "apps/one/env/server/.env.development": "PORT=4200\n",
    "apps/one/bunfig.toml": "env = false",
    "apps/two/package.json":
      '{"name":"two","dependencies":{"@prinpo/stack":"catalog:"},"scripts":{"dev":"stack dev"}}',
    "apps/two/src/index.html": "",
    "apps/two/vite.config.ts": "export default {server:{port:4200}};",
    "apps/two/bunfig.toml": "env = false",
    "apps/skip/package.json": '{"name":"skip","dependencies":{"@prinpo/stack":"catalog:"}}',
    "apps/skip/src/server/index.ts": "",
  });
  const result = run(join(root, "apps/one"), ["doctor", "--workspace", "--json"]);
  expect(result.status).toBe(0);
  const report = JSON.parse(result.stdout);
  expect(report.applications).toHaveLength(2);
  expect(report.issues).toEqual([]);
  const plain = run(root, ["doctor", "--workspace"]);
  expect(plain.status).toBe(0);
  expect(plain.stdout).toContain("Dev port: backend 4200");
  expect(plain.stdout).toContain("Dev port: frontend 4200");

  const fixed = "export default {server:{port:4200, strictPort:true}};";
  await writeFiles(root, {
    "apps/one/src/index.html": "",
    "apps/one/vite.config.ts": fixed,
    "apps/two/vite.config.ts": fixed,
  });
  const strict = run(join(root, "apps/one"), ["doctor", "--workspace", "--json"]);
  expect(strict.status).toBe(1);
  expect(JSON.parse(strict.stdout).issues).toEqual([
    "Duplicate port 4200: one frontend, two frontend",
  ]);
  const conflicts = run(root, ["doctor", "--workspace"]);
  expect(conflicts.status).toBe(1);
  expect(conflicts.stdout).toContain("! one  apps/one");
  expect(conflicts.stdout).toContain("! two  apps/two");
  expect(conflicts.stderr).toContain("Duplicate port 4200: one frontend, two frontend");
  await expect(readFile(join(root, "apps/one/resolved"))).rejects.toThrow();
});

test.each(["codegen", "load", "run"])(
  "env %s exposes the Stack runtime before a generated accessor is consumed",
  async (op) => {
    const path = "src/env-gen/nested/settings.ts";
    const cwd = await project({
      "env/server/.env.schema":
        "# @redact=false @preventLeaks=false\n# @generateTsTypes(path=../../src/env-gen/nested/settings.ts, exposeEnv=local, icons=false)\n# ---\n# @public\nTITLE=demo\n",
      "inspect.ts": `console.log(JSON.stringify({source: await Bun.file("${path}").text(),args:process.argv.slice(2)}));process.exit(7);`,
    });
    const result = run(cwd, [
      "env",
      op,
      "--server",
      ...(op === "run" ? ["--", "bun", "--no-env-file", "inspect.ts", "two words", "--help"] : []),
    ]);
    expect(result.status, result.stderr).toBe(op === "run" ? 7 : 0);
    const output = await readFile(join(cwd, path), "utf8");
    expect(output).toContain("@prinpo/stack/env");
    if (op === "run")
      expect(JSON.parse(result.stdout)).toEqual({ source: output, args: ["two words", "--help"] });
  },
);

test("only explicit server codegen migrates a disabled 0.1.2 accessor", async () => {
  const path = "src/env-gen/server.ts";
  const previous = "// THIS IS AN AUTOGENERATED FILE\nimport { ENV as _ENV } from 'varlock/env';\n";
  const cwd = await project({
    [path]: previous,
    "env/server/.env.schema":
      "# @generateTsTypes(path=../../src/env-gen/server.ts, exposeEnv=local, auto=false)\n# ---\n# @public\nTITLE=demo\n",
    "env/client/.env.schema":
      "# @generateTsTypes(path=../../src/env-gen/client.ts, exposeEnv=local)\n# ---\n# @public\nNAME=client\n",
  });
  for (const args of [
    ["load", "--server"],
    ["codegen", "--client"],
  ]) {
    const result = run(cwd, ["env", ...args]);
    expect(result.status, result.stderr).toBe(0);
    expect(await readFile(join(cwd, path), "utf8")).toBe(previous);
  }
  const generated = run(cwd, ["env", "codegen", "--server"]);
  expect(generated.status, generated.stderr).toBe(0);
  expect(await readFile(join(cwd, path), "utf8")).toContain("@prinpo/stack/env");
});

test("legacy TypeScript generators also resolve local accessors through Stack", async () => {
  const cwd = await project({
    "env/server/.env.schema":
      "# @generateTypes(lang=ts, path=../../src/env-gen/server.ts, exposeEnv=local)\n# ---\n# @public\nTITLE=demo\n",
  });
  const result = run(cwd, ["env", "codegen", "--server"]);
  expect(result.status, result.stderr).toBe(0);
  expect(await readFile(join(cwd, "src/env-gen/server.ts"), "utf8")).toContain("@prinpo/stack/env");
});

test("failed environment resolution preserves the failure and the generated import", async () => {
  const cwd = await project({
    "env/server/.env.schema":
      "# @generateTsTypes(path=../../src/env-gen/server.ts, exposeEnv=local)\n# ---\n# @required @sensitive\nSTACK_MISSING_TEST_VALUE=\n",
  });
  const result = run(cwd, ["env", "load", "--server"]);
  expect(result.status).not.toBe(0);
  expect(result.stdout + result.stderr).toContain("STACK_MISSING_TEST_VALUE");
  expect(await readFile(join(cwd, "src/env-gen/server.ts"), "utf8")).toContain("@prinpo/stack/env");
});

test("workspace doctor predicts the same React type conflict as init without blaming a backend", async () => {
  const root = await project({
    "package.json": JSON.stringify({
      workspaces: ["apps/*"],
      catalog: { "@types/react": "19.3.0" },
    }),
    "apps/api/package.json": JSON.stringify({
      name: "api",
      dependencies: { "@prinpo/stack": version },
    }),
    "apps/api/src/server/index.ts": "",
    "apps/api/bunfig.toml": "env = false",
  });
  const result = run(join(root, "apps/api"), ["doctor", "--workspace", "--json"]);
  const report = JSON.parse(result.stdout);
  const init = run(root, ["init", "apps/example", "--fullstack", "--portless", "--no-editor"]);
  expect(init.status).toBe(1);
  expect(init.stderr).toContain("Incompatible workspace version for @types/react: 19.3.0.");
  expect(await readdir(join(root, "apps"))).toEqual(["api"]);
  expect(result.status).toBe(1);
  expect(report.applications[0].dependencyIssues).toEqual([]);
  expect(report.starterIssues.backend).toEqual([]);
  expect(report.starterIssues.frontend).toEqual(report.starterIssues.fullstack);
  expect(report.starterIssues.fullstack).toHaveLength(1);
  const [issue] = report.starterIssues.fullstack;
  expect(issue).toContain(`Stack expects ${devDependencies["@types/react"]}.`);
  expect(init.stderr).toContain(issue);
  expect(report.issues).toEqual([`init --frontend, --fullstack: ${issue}`]);
  const plain = run(root, ["doctor", "--workspace"]);
  expect(plain.status).toBe(1);
  expect(plain.stdout).toContain("✓ api  apps/api");
  expect(plain.stdout).toContain("Compatible: --backend");
  expect(plain.stdout).toContain("Blocked: --frontend, --fullstack");
  expect(plain.stderr).toContain(
    `! @types/react  found 19.3.0 · expected ${devDependencies["@types/react"]}`,
  );
  expect(plain.stderr).toContain("stack init --frontend, --fullstack");
});

test("workspace doctor checks all declared tools independently of starter compatibility", async () => {
  const root = await project({
    "package.json": JSON.stringify({
      workspaces: ["apps/*"],
      catalog: { "@types/bun": "^1.4.0", "react-dom": "^19.0.0" },
      overrides: { "@types/bun": "catalog:" },
    }),
    "apps/shop/package.json": JSON.stringify({
      name: "shop",
      dependencies: {
        "@prinpo/stack": "file:../stack.tgz",
        react: "workspace:*",
        "react-dom": "catalog:",
      },
      devDependencies: {
        "@types/bun": "1.0.0",
        "@types/node": "26.6.10",
        "@types/react-dom": "18.0.0",
        "@types/react": "catalog:",
        typescript: "5.0.0",
        "@tanstack/react-router": "0.1.0",
      },
    }),
    "apps/react/package.json": '{"name":"react"}',
    "apps/shop/src/index.html": "",
    "apps/shop/bunfig.toml": "env = false",
    "apps/shop/vite.config.ts": "export default {}",
  });
  const result = run(root, ["doctor", "--workspace", "--json"]);
  expect(result.status).toBe(1);
  const report = JSON.parse(result.stdout);
  expect(report.starterIssues).toEqual({ frontend: [], backend: [], fullstack: [] });
  const problems = report.applications[0].dependencyIssues;
  expect(problems).toHaveLength(5);
  for (const dep of [
    "typescript",
    "@types/node",
    "@types/react",
    "@types/react-dom",
    "@tanstack/react-router",
  ])
    expect(problems).toContainEqual(expect.stringContaining(`expected ${dep} compatible`));
  expect(problems).toContainEqual(expect.stringContaining("missing catalog entry"));
  expect(report.issues).toEqual(problems.map((issue: string) => "shop: " + issue));
});

test("workspace doctor reports all catalog and override conflicts even before the first app", async () => {
  const root = await project({
    "package.json": JSON.stringify({
      workspaces: {
        packages: ["apps/*"],
        catalog: {
          typescript: "5.0.0",
          "@tanstack/react-router": "0.1.0",
          "@types/react-dom": "18.0.0",
        },
      },
      overrides: { typescript: "catalog:", "@types/node": "catalog:", "@types/bun": "1.0.0" },
    }),
  });
  const result = run(root, ["doctor", "--workspace", "--json"]);
  expect(result.status).toBe(1);
  const { issues, starterIssues } = JSON.parse(result.stdout);
  expect(issues).toHaveLength(5);
  const plain = run(root, ["doctor", "--workspace"]);
  expect(plain.status).toBe(1);
  expect(plain.stdout).toContain("○ No Stack applications detected");
  expect(plain.stdout).toContain("○ No shared packages detected");
  expect(plain.stdout).toContain("Blocked: --frontend, --backend, --fullstack");
  expect(plain.stderr).toContain("missing catalog entry");
  expect(starterIssues.backend).toHaveLength(3);
  expect(starterIssues.backend).toContain("Missing workspace catalog entry for @types/node.");
  for (const dep of ["typescript", "@types/bun"])
    expect(starterIssues.backend).toContainEqual(expect.stringContaining(`version for ${dep}:`));
  expect(starterIssues.frontend).toEqual(starterIssues.fullstack);
  expect(starterIssues.fullstack).toHaveLength(5);
  for (const dep of ["@tanstack/react-router", "@types/react-dom"])
    expect(starterIssues.fullstack).toContainEqual(expect.stringContaining(`version for ${dep}:`));
});

const loginServer = `
import { Elysia, startServer } from "@prinpo/stack/server";
import { betterAuth, createAuthHelpers } from "@prinpo/stack/auth";
import { organization } from "@prinpo/stack/auth/plugins";
await startServer(async () => {
  const auth = betterAuth({
    baseURL: process.env.CLI_AUTH_URL,
    secret: "local-login-integration-test-secret-0123456789",
    advanced: { cookiePrefix: "fixture" },
    emailAndPassword: { enabled: true },
    plugins: [organization({sendInvitationEmail: async () => {}})],
  });
  const helpers = createAuthHelpers(auth);
  const app = new Elysia().use(helpers.elysia())
    .get("/api/me", ({user}) => user.email, {auth: true})
    .get("/api/role", async context => (await helpers.getMembership(context, "demo"))?.role ?? "none");
  return {app};
});`;

const identities = `
export default {
  async admin(test) {
    const user = await test.saveUser(test.createUser({email: "admin@example.test"}));
    const org = await test.saveOrganization(test.createOrganization({slug: "demo"}));
    await test.addMember({userId:user.id, organizationId:org.id, role:"admin"});
    return {userId:user.id, session:{activeOrganizationId:org.id}};
  },
  async outsider(test) {
    const user = await test.saveUser(test.createUser({email:"outsider@example.test"}));
    return {userId:user.id};
  },
  missing: {userId: "missing"},
};`;

async function loginFixture(args: string[], enabled = true, external = false) {
  const cwd = await project({
    "src/server/index.ts": loginServer,
    ...(enabled && { "auth.dev.ts": identities }),
  });
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const direct = args[0] === "--preload";
  if (args[0] !== "dev") {
    const build = run(cwd, ["build"]);
    expect(build.status, build.stdout + build.stderr).toBe(0);
    await expect(readFile(join(cwd, "dist/server/auth.dev.ts"))).rejects.toThrow();
  }
  const server = launch(
    cwd,
    direct ? args.slice(1) : args,
    {
      PORT: String(port),
      CLI_AUTH_URL: external ? "https://example.com" : origin,
      ...(direct && { NODE_ENV: "development", APP_ENV: "development", _STACK_LOCAL_SESSION: "1" }),
    },
    direct ? "--preload" : cli,
  );
  await waitForLoginServer(origin, server);
  return { cwd, origin, server };
}

async function waitForLoginServer(origin: string, server: ReturnType<typeof launch>) {
  await expect
    .poll(
      async () => {
        try {
          return (await fetch(origin + "/api/me")).status;
        } catch {
          return server.output();
        }
      },
      { timeout: 7000 },
    )
    .toBe(401);
}

test("auth login issues single-use browser URLs and Playwright state with real authorization", async () => {
  const { cwd, origin, server } = await loginFixture(["dev"]);
  const login = (...args: string[]) => run(cwd, ["auth", "login", ...args]);
  expect(login("--help").stdout).toContain("--playwright");
  expect(login().status).toBe(1);
  expect(login("--as", "admin", "--env", "production").status).toBe(1);
  for (const key of ["NODE_ENV", "APP_ENV"]) {
    const production = run(cwd, ["auth", "login", "--as", "admin"], { [key]: "production" });
    expect(production.status).toBe(1);
    expect(production.stdout).toBe("");
    expect(production.stderr).toContain("unavailable in production");
  }
  expect(login("--as", "constructor").stderr).toContain("Unknown identity");
  expect(login("--as", "missing").status).toBe(1);
  const admin = login("--as", "admin");
  expect(admin.status, admin.stderr + server.output()).toBe(0);
  const url = new URL(admin.stdout.trim());
  expect(url.origin).toBe(origin);
  expect(url.search).toBe("");
  expect(url.hash.length).toBeGreaterThan(32);
  const page = await fetch(url);
  expect(page.headers.get("cache-control")).toBe("no-store");
  expect(await page.text()).toContain("history.replaceState");
  const redeem = (from: string, token: string) =>
    fetch(url, { method: "POST", headers: { origin: from, authorization: "Bearer " + token } });
  const ticket = url.hash.slice(1);
  expect((await redeem("https://example.com", ticket)).status).toBe(403);
  expect((await redeem(origin, "admin")).status).toBe(403);
  const responses = await Promise.all([redeem(origin, ticket), redeem(origin, ticket)]);
  expect(responses.map((r) => r.status).sort((a, b) => a - b)).toEqual([204, 403]);
  const cookie = responses.find((r) => r.ok)?.headers.get("set-cookie");
  expect(cookie).toContain("HttpOnly");
  const headers = { cookie: cookie!.split(";")[0] };
  expect(await (await fetch(origin + "/api/me", { headers })).text()).toBe("admin@example.test");
  expect(await (await fetch(origin + "/api/role", { headers })).text()).toBe("admin");
  const sessionInfo = await fetch(origin + "/api/auth/get-session", { headers });
  expect(await sessionInfo.json()).toMatchObject({
    session: { activeOrganizationId: expect.any(String) },
  });
  const outsider = login("--as=outsider", "--playwright");
  expect(outsider.status, outsider.stderr).toBe(0);
  const state = JSON.parse(outsider.stdout);
  expect(state).toMatchObject({
    origins: [],
    cookies: [{ name: "fixture.session_token", domain: "127.0.0.1", httpOnly: true, path: "/" }],
  });
  const [session] = state.cookies;
  const other = { headers: { cookie: session.name + "=" + session.value } };
  expect(await (await fetch(origin + "/api/me", other)).text()).toBe("outsider@example.test");
  expect(await (await fetch(origin + "/api/role", other)).text()).toBe("none");
  expect(server.output()).not.toContain(ticket);
  expect(server.output()).not.toContain(session.value);
}, 20000);

test.each([
  { args: ["dev"], enabled: false },
  { args: ["dev", "--env", "production"], enabled: true },
  { args: ["preview"], enabled: true },
  { args: ["start"], enabled: true },
  { args: ["start", "--env", "development"], enabled: true },
  {
    args: ["--preload", resolve(stackRoot, "src/auth/dev-login.ts"), "dist/server/index.js"],
    enabled: true,
  },
])(
  "auth login is absent for $args with opt-in=$enabled",
  async ({ args, enabled }) => {
    const { cwd, origin } = await loginFixture(args, enabled);
    await expectLoginAbsent(cwd, origin);
  },
  20000,
);

test("auth login rejects non-local origins", async () => {
  const { cwd } = await loginFixture(["dev"], true, true);
  const result = run(cwd, ["auth", "login", "--as", "admin"]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("local Better Auth baseURL");
}, 15000);

async function expectLoginAbsent(cwd: string, origin: string, entry = cli) {
  for (const method of ["GET", "POST"]) {
    const response = await fetch(origin + "/api/__stack/login", {
      method,
      headers: { origin, authorization: "Bearer unused" },
    });
    expect(response.status).toBe(404);
    expect(response.headers.has("set-cookie")).toBe(false);
  }
  for (const extra of [[], ["--playwright"]]) {
    const result = run(cwd, ["auth", "login", "--as", "admin", ...extra], {}, entry);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("No local login service");
  }
}

test("a built server rejects credentials issued by development login", async () => {
  const cwd = await project({
    "src/server/index.ts": `
      import { SQL } from "bun";
      import { drizzle } from "@prinpo/stack/database/bun-sql/sqlite";
      import { drizzleAdapter } from "@prinpo/stack/auth/adapters/drizzle";
      import * as schema from "./auth.generated";
      const client = new SQL("sqlite://shared.sqlite");
      if (process.env.NODE_ENV === "development") {
        for (const sql of (await Bun.file("migration.sql").text()).split("--> statement-breakpoint"))
          if (sql.trim()) await client.unsafe(sql);
      }
      const db = drizzle({client, relations:schema.authRelations});
      ${loginServer.replace("baseURL:", 'database: drizzleAdapter(db, {provider:"sqlite", schema}), session: {cookieCache:{enabled:true}}, baseURL:')}
    `,
    "auth.dev.ts": identities,
    "src/server/auth.generated.ts": await readFile(
      "examples/fullstack/src/server/database/auth.generated.ts",
      "utf8",
    ),
    "migration.sql": await readFile(
      "examples/fullstack/migrations/20261112082425_auth/migration.sql",
      "utf8",
    ),
  });
  const port = await freePort();
  const origin = "http://127.0.0.1:" + port;
  const env = { PORT: String(port), CLI_AUTH_URL: origin };
  const dev = launch(cwd, ["dev"], env);
  await waitForLoginServer(origin, dev);
  const credentials = { email: "ordinary@example.test", password: "example-local-test-password" };
  async function passwordSession(action: "sign-up" | "sign-in") {
    const response = await fetch(origin + "/api/auth/" + action + "/email", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(
        action === "sign-up" ? { ...credentials, name: "Ordinary user" } : credentials,
      ),
    });
    expect(response.status).toBe(200);
    const cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const profile = await fetch(origin + "/api/me", { headers: { cookie } });
    expect(await profile.text()).toBe(credentials.email);
  }
  await passwordSession("sign-up");
  const state = run(cwd, ["auth", "login", "--as", "admin", "--playwright"]);
  expect(state.status, state.stderr + dev.output()).toBe(0);
  const [cookie] = JSON.parse(state.stdout).cookies;
  const headers = { cookie: cookie.name + "=" + cookie.value };
  const devSession = await fetch(origin + "/api/auth/get-session", { headers });
  expect((await devSession.json()).user.email).toBe("admin@example.test");
  const cached = devSession.headers.getSetCookie().map((value) => value.split(";")[0]);
  expect(cached.some((value) => value.startsWith("fixture.session_data="))).toBe(true);
  const cachedHeaders = { cookie: [headers.cookie, ...cached].join("; ") };
  expect((await fetch(origin + "/api/me", { headers: cachedHeaders })).status).toBe(200);
  const link = run(cwd, ["auth", "login", "--as", "outsider"]);
  expect(link.status, link.stderr).toBe(0);
  const url = new URL(link.stdout.trim());
  dev.child.kill("SIGTERM");
  await once(dev.child, "exit");
  const build = run(cwd, ["build"]);
  expect(build.status, build.stderr).toBe(0);
  const prod = launch(cwd, ["start"], env);
  await waitForLoginServer(origin, prod);
  await expectLoginAbsent(cwd, origin);
  const redeem = await fetch(url, {
    method: "POST",
    headers: { origin, authorization: "Bearer " + url.hash.slice(1) },
  });
  expect(redeem.status).toBe(404);
  expect(redeem.headers.has("set-cookie")).toBe(false);
  for (const requestHeaders of [headers, cachedHeaders]) {
    expect((await fetch(origin + "/api/me", { headers: requestHeaders })).status).toBe(401);
    expect(
      await (await fetch(origin + "/api/auth/get-session", { headers: requestHeaders })).json(),
    ).toBeNull();
  }
  await passwordSession("sign-in");
}, 30000);

test("standalone production serves the built app without development login", async () => {
  const cwd = await project({
    "package.json": JSON.stringify({
      name: "login-standalone",
      dependencies: { "@prinpo/stack": version },
    }),
    "src/server/index.ts": loginServer,
    "src/index.html": "<html><head></head><body>production</body></html>",
    "auth.dev.ts": 'throw new Error("Development identities must never load in a build")',
  });
  const result = run(cwd, ["build", "--standalone", "--env", "development"]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const target = await mkdtemp(join(tmpdir(), "login-standalone-"));
  directories.push(target);
  await cp(join(cwd, "dist/standalone"), target, { recursive: true, verbatimSymlinks: true });
  await rm(cwd, { recursive: true, force: true });
  for (const file of ["auth.dev.ts", "dist/server/auth.dev.ts", "dist/client/auth.dev.ts"]) {
    await expect(readFile(join(target, file))).rejects.toMatchObject({ code: "ENOENT" });
  }
  const port = await freePort();
  const origin = "http://127.0.0.1:" + port;
  const entry = join(target, "node_modules/.bin/stack");
  const server = launch(target, ["start"], { PORT: String(port), CLI_AUTH_URL: origin }, entry);
  await waitForLoginServer(origin, server);
  expect(await (await fetch(origin)).text()).toContain("production");
  await expectLoginAbsent(target, origin, entry);
}, 60000);
