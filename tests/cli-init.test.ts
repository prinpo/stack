import { spawnSync } from "node:child_process";
import { mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, test } from "vite-plus/test";

import { createTestDirectory } from "./test-utils/directory";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((cwd) => rm(cwd, { recursive: true, force: true })));
});

async function project() {
  const cwd = await createTestDirectory("init");
  directories.push(cwd);
  return cwd;
}

function run(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSync("bun", ["--no-env-file", resolve("src/cli/main.ts"), "init", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, CI: "1", NO_COLOR: "1", ...env },
    timeout: 20_000,
  });
}

test("init creates a Bun workspace member without nested Git, hooks or install policy", async () => {
  const cwd = await project();
  const manifest = JSON.stringify({ private: true, workspaces: ["apps/*"] });
  await writeFile(resolve(cwd, "package.json"), manifest);
  const result = run(cwd, ["apps/shop"], {
    BUN_CONFIG_REGISTRY: "http://127.0.0.1:1",
    BUN_INSTALL_CACHE_DIR: resolve(cwd, "cache"),
  });
  expect(result.stderr).toContain("Project retained");
  const directory = resolve(cwd, "apps/shop");
  const pkg = JSON.parse(await readFile(resolve(directory, "package.json"), "utf8"));
  expect(pkg.name).toBe("shop");
  expect(pkg.scripts.dev).toBe("stack dev");
  expect(pkg.scripts.prepare).toBeUndefined();
  expect(pkg.overrides).toBeUndefined();
  expect(await readdir(directory)).not.toContain(".git");
  expect(await readFile(resolve(directory, "bunfig.toml"), "utf8")).toBe("env = false\n");
  expect(await readFile(resolve(cwd, "package.json"), "utf8")).toBe(manifest);
});

test("init checks workspace membership and parent directories before creating files", async () => {
  const cwd = await project();
  await writeFile(
    resolve(cwd, "package.json"),
    JSON.stringify({
      workspaces: { packages: ["apps/*", "!apps/excluded", "links/*"] },
    }),
  );
  await symlink("apps", resolve(cwd, "links"));
  for (const path of ["other/shop", "apps/excluded", "apps/../shop", "links/shop"]) {
    expect(run(cwd, [path]).status).toBe(1);
  }
  expect((await readdir(cwd)).sort()).toEqual(["links", "package.json"]);
});

test("init rejects invalid project names before writing files", async () => {
  const cwd = await project();
  const result = run(cwd, ["../outside"]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("unscoped npm package name");
  expect(await readdir(cwd)).toEqual([]);
});

test("init rejects dangling destination symlinks", async () => {
  const cwd = await project();
  await symlink("missing", resolve(cwd, "my-app"));
  const result = run(cwd, ["my-app"]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Destination already exists");
  expect(await readdir(cwd)).toEqual(["my-app"]);
});

test("failed installs retain the starter with actionable recovery instructions", async () => {
  const cwd = await project();
  const result = run(cwd, ["my-app", "--no-editor"], {
    BUN_CONFIG_REGISTRY: "http://127.0.0.1:1",
    BUN_INSTALL_CACHE_DIR: resolve(cwd, "cache"),
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Project retained");
  expect(result.stderr).toContain("bun install");
  expect(result.stderr).toContain("bun run fmt");
  expect(await readFile(resolve(cwd, "my-app/AGENTS.md"), "utf8")).toContain(
    "docs/consumer/README.md",
  );
  const files = await readdir(resolve(cwd, "my-app"));
  expect(files).toContain(".git");
  expect((await readdir(resolve(cwd, "my-app/src"))).sort()).toEqual([
    "index.html",
    "main.tsx",
    "routeTree.gen.ts",
    "routes",
  ]);
  expect((await readdir(resolve(cwd, "my-app/src/routes"))).sort()).toEqual([
    "__root.tsx",
    "index.tsx",
  ]);
  expect(files).not.toContain(".zed");
});

test.each([
  [[], "project name is required"],
  [["my-app", "--editor", "vim"], "Unknown editor"],
  [["my-app", "--editor", "zed", "--no-editor"], "cannot be combined"],
  [["my-app", "--wat"], "Unknown option"],
  [["my_app", "--portless"], "DNS label"],
  [["my-app", "second"], "one project name"],
])("init validates unattended arguments %j before creating files", async (args, message) => {
  const cwd = await project();
  const result = run(cwd, args);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(message);
  expect(await readdir(cwd)).toEqual([]);
});

test("init rejects an existing empty directory and explains editor flags in help", async () => {
  const cwd = await project();
  await mkdir(resolve(cwd, "my-app"));
  const result = run(cwd, ["my-app"]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Destination already exists");
  const help = run(cwd, ["--help"]);
  expect(help.status).toBe(0);
  expect(help.stdout).toContain("--editor");
  expect(help.stdout).toContain("--no-editor");
  expect(help.stdout).toContain("--portless");
});

test("init rejects incompatible workspace versions before creating an app", async () => {
  const cwd = await project();
  await writeFile(
    resolve(cwd, "package.json"),
    JSON.stringify({ workspaces: ["apps/*"], catalog: { react: "17.0.0" } }),
  );
  const result = run(cwd, ["apps/shop", "--fullstack"]);
  expect(result.stderr).toContain("react");
  expect(await readdir(cwd)).toEqual(["package.json"]);
});

test.each([
  [{ packageManager: "bun@1.2.0" }, "Workspace Bun"],
  [{ overrides: { vite: "catalog:" } }, "Missing workspace catalog entry"],
  [{ catalog: { vite: "8.0.0" } }, "Incompatible workspace version for vite"],
])("workspace init rejects invalid root policy %j before writing", async (policy, message) => {
  const cwd = await project();
  await writeFile(
    resolve(cwd, "package.json"),
    JSON.stringify({ workspaces: ["apps/*"], ...policy }),
  );
  const result = run(cwd, ["apps/shop", "--fullstack"]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(message);
  expect(await readdir(cwd)).toEqual(["package.json"]);
});

test("a backend starter inherits workspace policy and omits the browser and React", async () => {
  const cwd = await project();
  await writeFile(resolve(cwd, "package.json"), JSON.stringify({ workspaces: ["apps/*"] }));
  await writeFile(resolve(cwd, "vite.config.ts"), "export default {}");
  await writeFile(resolve(cwd, "tsconfig.json"), "{}");
  await writeFile(resolve(cwd, "AGENTS.md"), "root");
  const result = run(cwd, ["apps/api", "--backend", "--portless"], {
    BUN_CONFIG_REGISTRY: "http://127.0.0.1:1",
    BUN_INSTALL_CACHE_DIR: resolve(cwd, "cache"),
  });
  expect(result.stderr).toContain("Project retained");
  const directory = resolve(cwd, "apps/api");
  const pkg = JSON.parse(await readFile(resolve(directory, "package.json"), "utf8"));
  expect(pkg.dependencies.react).toBeUndefined();
  expect(pkg.devDependencies["@types/react"]).toBeUndefined();
  expect(pkg.scripts.dev).toBe("portless --name api stack dev");
  expect(await readdir(resolve(directory, "src"))).toEqual(["server"]);
  expect(await readFile(resolve(directory, "vite.config.ts"), "utf8")).not.toMatch(
    /lint:|fmt:|@prinpo/,
  );
  expect(JSON.parse(await readFile(resolve(directory, "tsconfig.json"), "utf8")).extends).toBe(
    "../../tsconfig.json",
  );
  expect(await readdir(directory)).not.toContain("AGENTS.md");
});
