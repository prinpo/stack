import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, vi } from "vite-plus/test";

import stack from "../packages/stack/package.json";
import { createTestDirectory } from "../packages/stack/tests/test-utils/directory";
import { inbox } from "../packages/stack/tests/test-utils/smtp";
import { command } from "../scripts/release/command";
import { preparePackage, validatePackage } from "../scripts/release/package";
import { withReleaseServices } from "../scripts/release/services";

test("the release gate never uses ambient service URLs when Docker is unavailable", async () => {
  const cwd = await createTestDirectory("release-no-docker");
  const check = vi.fn(async () => {});
  try {
    vi.stubEnv("PATH", cwd);
    vi.stubEnv("DATABASE_URL", "postgresql://example.invalid/app");
    vi.stubEnv("JOBS_REDIS_URL", "redis://example.invalid");
    vi.stubEnv("STACK_RELEASE_SERVICES", "auto");
    await withReleaseServices(cwd, check);
    vi.stubEnv("STACK_RELEASE_SERVICES", "required");
    await expect(withReleaseServices(cwd, check)).rejects.toThrow("local Docker socket");
    expect(check).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
    await rm(cwd, { recursive: true, force: true });
  }
});

test("a nightly tarball works in installed consumers and relocated workspace deployments", async () => {
  const output = await createTestDirectory("release-test");
  try {
    const tarball = await preparePackage(output, "0.1.0-nightly.20261101.42");
    const checksum = await Bun.file(join(output, "SHA256SUMS")).text();
    await preparePackage(output, "0.1.0-nightly.20261101.42");
    expect(await Bun.file(join(output, "SHA256SUMS")).text()).toBe(checksum);
    const files = command(["tar", "-tzf", tarball], output).split("\n");
    const manifest = JSON.parse(command(["tar", "-xOf", tarball, "package/package.json"], output));
    expect(manifest).toMatchObject({
      name: "@prinpo/stack",
      version: "0.1.0-nightly.20261101.42",
      bin: stack.bin,
      exports: stack.exports,
      sideEffects: stack.sideEffects,
      dependencies: stack.dependencies,
      peerDependencies: stack.peerDependencies,
      peerDependenciesMeta: stack.peerDependenciesMeta,
    });
    for (const field of [
      "private",
      "workspaces",
      "scripts",
      "devDependencies",
      "devEngines",
      "overrides",
    ])
      expect(manifest).not.toHaveProperty(field);
    expect(files).toContain("package/LICENSE");
    expect(files).toContain("package/src/generated/dashboard/THIRD_PARTY_LICENSES");
    expect(files).not.toContain("package/src/generated/dashboard.js");
    expect(files).not.toContain("package/src/generated/dashboard/workers-dashboard.js");
    expect(files.some((file) => /^package\/(tests|scripts|packages|examples)\//.test(file))).toBe(
      false,
    );
    const docs = [...new Bun.Glob("docs/consumer/**/*.md").scanSync("packages/stack")];
    expect(files).toEqual(expect.arrayContaining(docs.map((file) => `package/${file}`)));
    expect(files).toContain("package/docs/consumer/containers.md");
    expect(files).not.toContain("package/docs/README.md");
    expect(command(["tar", "-xOf", tarball, "package/README.md"], output)).toMatch(
      /^# @prinpo\/stack\n/,
    );
    expect(
      files.some((file) => /^package\/docs\/(?:agents|adr|milestones|research)\//.test(file)),
    ).toBe(false);
    expect(files).not.toContain("package/docs/releases.md");
    expect(files).not.toContain("package/docs/self-hosted-runner.md");
    await checkStandaloneMail(tarball);
    await validatePackage(tarball, "0.1.0-nightly.20261101.42");
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}, 180_000);

/** The dashboard loads its assets on startup, before a snapshot needs Redis. */
async function checkDashboard(cwd: string, env: NodeJS.ProcessEnv) {
  await writeFile(
    join(cwd, "src/server/jobs.ts"),
    `
import {defineQueue} from "@prinpo/stack/jobs";
export const jobs={queues:{mail:defineQueue("mail",{jobs:{}})},connection:{url:"redis+unix://"+process.cwd()+"/unused.sock"}};
`,
  );
  const dashboard = Bun.spawn(["./node_modules/.bin/stack", "jobs", "dashboard"], {
    cwd,
    env,
    stdout: "pipe",
    stderr: "inherit",
    timeout: 10_000,
  });
  try {
    let output = "";
    const decoder = new TextDecoder();
    for await (const chunk of dashboard.stdout) {
      output += decoder.decode(chunk);
      const origin = output.match(/http:\/\/127\.0\.0\.1:\d+(?=\/#)/)?.[0];
      if (!origin) continue;
      for (const asset of ["/", "/dashboard.js", "/dashboard.css"]) {
        const response = await fetch(origin + asset);
        expect(response.status).toBe(200);
        expect(await response.text()).not.toBe("");
      }
      expect((await fetch(origin + "/snapshot")).status).toBe(401);
      return;
    }
    throw new Error("Installed dashboard exited before readiness");
  } finally {
    dashboard.kill();
    await dashboard.exited;
  }
}

async function checkStandaloneMail(tarball: string) {
  const root = await mkdtemp(join(tmpdir(), "stack-packed-mail-"));
  const app = join(root, "app");
  const deployed = join(root, "deployed");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    VARLOCK_TELEMETRY_DISABLED: "1",
    APP_ENV: "production",
  };
  delete env.NODE_PATH;
  delete env.STACK_JOBS_DASHBOARD_REDIS_URL;
  try {
    await mkdir(join(app, "src/server"), { recursive: true });
    await writeFile(
      join(app, "package.json"),
      JSON.stringify({ private: true, type: "module", dependencies: { "@prinpo/stack": tarball } }),
    );
    command(["bun", "install", "--ignore-scripts", "--omit", "peer"], app, env);
    await checkDashboard(app, { ...env, APP_ENV: "development" });
    await copyFile(resolve("tests/fixtures/packed-mail.ts"), join(app, "src/server/index.ts"));
    command(["./node_modules/.bin/stack", "build", "--standalone"], app, env);
    await rename(join(app, "dist/standalone"), deployed);
    await rm(app, { recursive: true });
    for (const asset of [
      "cli/jobs-dashboard",
      "generated/dashboard",
      "generated/dashboard.js",
      "generated/dashboard.css",
    ])
      expect(existsSync(join(deployed, "node_modules/@prinpo/stack/src", asset))).toBe(false);
    command(["./node_modules/.bin/stack", "verify", "--standalone"], deployed, env);
    const server = await inbox();
    try {
      const child = Bun.spawn(["./node_modules/.bin/stack", "start"], {
        cwd: deployed,
        env: { ...env, SMTP_PORT: String(server.options.port) },
        timeout: 15_000,
        stderr: "inherit",
      });
      expect(await child.exited).toBe(0);
      expect(server.commands.filter((line) => line === "DATA")).toHaveLength(1);
      expect(server.data).toContain("Subject: Packed form");
      expect(server.data).toContain("Delivered");
    } finally {
      await server.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
