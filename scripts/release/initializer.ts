import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { command } from "./command";
import { documentedExample } from "./documentation";

/** Publish only the candidate tarball to an ephemeral registry, not to npm. */
export async function validateInitializer(
  tarball: string,
  version: string,
  cli: string,
  env: NodeJS.ProcessEnv,
) {
  const root = await mkdtemp(join(tmpdir(), "stack-init-consumer-"));
  let registry: ReturnType<typeof spawn> | undefined;
  try {
    const script = join(root, "registry.ts");
    await writeFile(
      script,
      `
const tarball=Bun.file(process.argv[2]);
const manifest=JSON.parse(process.argv[3]);
const shasum=new Bun.CryptoHasher("sha1").update(await tarball.arrayBuffer()).digest("hex");
const server=Bun.serve({hostname:"127.0.0.1",port:0,fetch(request){
  const url=new URL(request.url);
  if(url.pathname==="/stack.tgz")return new Response(tarball);
  if(decodeURIComponent(url.pathname)==="/@prinpo/stack")return Response.json({name:manifest.name,"dist-tags":{latest:manifest.version},versions:{[manifest.version]:{...manifest,dist:{tarball:new URL("/stack.tgz",url).href,shasum}}}});
  return Response.redirect("https://registry.npmjs.org"+url.pathname+url.search,302);
}});
console.log(server.url.origin);
`,
    );
    const manifest = command(["tar", "-xOf", tarball, "package/package.json"], root);
    registry = spawn("bun", ["--no-env-file", script, tarball, manifest], {
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    const origin = await new Promise<string>((done, reject) => {
      const timer = setTimeout(() => reject(new Error("Registry did not start")), 10_000);
      registry!.once("error", reject);
      registry!.once("exit", () => {
        clearTimeout(timer);
        reject(new Error("Registry exited before readiness"));
      });
      registry!.stdout!.once("data", (chunk) => {
        clearTimeout(timer);
        done(String(chunk).trim());
      });
    });
    const bin = join(root, "bin");
    await mkdir(bin);
    const bun = command(["bun", "--eval", "console.log(process.execPath)"], root);
    await symlink(bun, join(bin, "bun"));
    // Exclude user/global package-manager bin directories; every vp must be local.
    const path = `${bin}:/usr/bin:/bin`;
    const installEnv: NodeJS.ProcessEnv = {
      ...env,
      PATH: path,
      BUN_CONFIG_REGISTRY: origin,
      CI: "1",
    };
    delete installEnv.VITEST;
    command(
      [
        "bun",
        "--eval",
        'if(Bun.which("vp"))throw new Error("Global vp leaked into initializer validation");',
      ],
      root,
      installEnv,
    );
    const result = command(
      [cli, "init", "starter-app", "--editor", "zed", "--editor", "vscode"],
      root,
      installEnv,
    );
    if (!result.includes("Ready")) throw new Error("Initializer did not finish");
    const app = join(root, "starter-app");
    const pkg = JSON.parse(await readFile(join(app, "package.json"), "utf8"));
    const installed = JSON.parse(
      await readFile(join(app, "node_modules/@prinpo/stack/package.json"), "utf8"),
    );
    if (pkg.dependencies["@prinpo/stack"] !== version || installed.version !== version)
      throw new Error("Initializer did not pin its own release");
    for (const file of [
      "src/index.html",
      "src/main.tsx",
      "src/routes/__root.tsx",
      "src/routes/index.tsx",
      "src/routeTree.gen.ts",
    ])
      await access(join(app, file));
    await access(join(app, ".zed/settings.json"));
    await access(join(app, ".vscode/extensions.json"));
    if (
      !(await readFile(join(app, "AGENTS.md"), "utf8")).includes(
        "node_modules/@prinpo/stack/docs/consumer/README.md",
      )
    )
      throw new Error("Missing agent docs pointer");
    if (command(["git", "branch", "--show-current"], app) !== "main")
      throw new Error("Wrong initial branch");
    if (command(["git", "log", "--all", "--oneline"], app) !== "")
      throw new Error("Unexpected initial commit");
    if (!command(["git", "config", "core.hooksPath"], app)) throw new Error("Missing Git hooks");
    command(["bun", "install", "--frozen-lockfile"], app, installEnv);
    for (const task of ["check", "lint", "test"]) command(["bun", "run", task], app, installEnv);
    command(["bun", "--bun", "vp", "fmt", "--check"], app, installEnv);
    command(["git", "add", "README.md"], app, installEnv);
    command(["git", "hook", "run", "pre-commit"], app, installEnv);
    // The starter's Vite plugins must leave both test locations discoverable.
    await mkdir(join(app, "tests"));
    for (const location of ["src", "tests"]) {
      await writeFile(
        join(app, location, "probe.test.ts"),
        'import {test,expect} from "vite-plus/test"; test("discovered",()=>expect(1).toBe(1));',
      );
    }
    const tests = command(["bun", "run", "test"], app, installEnv);
    if (!tests.includes("2 passed")) throw new Error("Tests were not discovered at both locations");
    await writeFile(join(app, "src/type-error.ts"), 'export const count: number = "wrong";');
    let rejected = false;
    try {
      command(["bun", "--bun", "vp", "check", "--no-fmt"], app, installEnv);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("TS2322")) throw error;
      rejected = true;
    }
    if (!rejected) throw new Error("Generated checks did not catch a TypeScript error");
    await rm(join(app, "src/type-error.ts"));
    // An isolated install exposes bare imports emitted by the splitter.
    const bunfig = join(app, "bunfig.toml");
    await writeFile(bunfig, (await readFile(bunfig, "utf8")).replace('"hoisted"', '"isolated"'));
    await rm(join(app, "node_modules"), { recursive: true });
    command(["bun", "install"], app, installEnv);
    // Bound actual deployment bytes for installed starters, including peers.
    function standalone(directory: string, budgetMB: number) {
      const summary = command(["bun", "run", "build", "--standalone"], directory, installEnv);
      const bytes = Number(/Standalone\s+.*?\((\d+) bytes\)/.exec(summary)?.[1]);
      if (!(bytes > 0 && bytes < budgetMB * 1_000_000))
        throw new Error(
          `Standalone budget exceeded or missing for ${directory} (${budgetMB} MB)\n${summary}`,
        );
    }
    standalone(app, 20);
    await access(join(app, "dist/client/index.html"));
    command([cli, "init", "no-editors"], root, installEnv);
    const plain = await readdir(join(root, "no-editors"));
    if (plain.includes(".zed") || plain.includes(".vscode"))
      throw new Error("Unattended initialization generated unsolicited editor settings");

    const workspace = join(root, "workspace");
    await mkdir(workspace);
    const manifestPath = join(workspace, "package.json");
    const packageRoot = join(app, "node_modules/@prinpo/stack");
    const example = (heading: string, language: string) =>
      documentedExample(packageRoot, "monorepo.md", heading, language);
    const workspaceManifest = JSON.parse(await example("Workspace root", "json"));
    workspaceManifest.catalog["@prinpo/stack"] = version;
    const workspacePackage = JSON.stringify(workspaceManifest);
    await writeFile(
      join(workspace, "bunfig.toml"),
      'env = false\n[install]\nlinker = "isolated"\nauto = "disable"\n',
    );
    await writeFile(join(workspace, "AGENTS.md"), "Workspace rules");
    await writeFile(join(workspace, "tsconfig.base.json"), '{"compilerOptions":{"strict":true}}');
    await writeFile(manifestPath, workspacePackage);
    command([cli, "init", "apps/service", "--portless", "--fullstack"], workspace, installEnv);
    const member = join(workspace, "apps/service");
    const memberPackage = JSON.parse(await readFile(join(member, "package.json"), "utf8"));
    if (
      memberPackage.scripts.dev !== "portless --name service stack dev" ||
      memberPackage.scripts.prepare
    )
      throw new Error("Incorrect workspace scripts");
    if ((await readFile(manifestPath, "utf8")) !== workspacePackage)
      throw new Error("Initializer changed the workspace manifest");
    await access(join(workspace, "bun.lock"));
    const files = await readdir(member);
    if (files.includes(".git") || files.includes("bun.lock"))
      throw new Error("Initializer nested a repository or lockfile");
    // Migrate the installed starter using the shipped examples. No direct Varlock
    // dependency or parent node_modules should be available to the generated code.
    const shared = join(workspace, "packages/messages");
    await mkdir(shared, { recursive: true });
    await writeFile(join(shared, "package.json"), await example("Share a source package", "json"));
    await writeFile(join(shared, "index.ts"), await example("Share a source package", "ts"));
    memberPackage.dependencies["@demo/messages"] = "workspace:*";
    await writeFile(join(member, "package.json"), JSON.stringify(memberPackage));
    await writeFile(
      join(member, "src/server/app.ts"),
      (await example("Use the shared package", "ts")) +
        '\nexport { ENV } from "../env-gen/server";\n',
    );
    await writeFile(
      join(member, "vite.config.ts"),
      await documentedExample(
        packageRoot,
        "migration-0.1.2.md",
        "Update URLs and Vite configuration",
        "ts",
      ),
    );
    for (const side of ["server", "client"])
      await mkdir(join(member, "env", side), { recursive: true });
    await writeFile(
      join(member, "env/server/.env.schema"),
      await documentedExample(
        packageRoot,
        "migration-0.1.2.md",
        "Regenerate environment accessors",
        "dotenv",
      ),
    );
    await writeFile(
      join(member, "env/client/.env.schema"),
      await documentedExample(packageRoot, "env.md", "Schemas, values, and typed access", "dotenv"),
    );
    await writeFile(join(member, "env/client/.env"), "CLIENT_PUBLIC_STATIC=workspace\n");
    await writeFile(
      join(member, "src/main.tsx"),
      'import { ENV } from "./env-gen/client";\ndocument.title = ENV.CLIENT_PUBLIC_DYNAMIC;\n' +
        (await readFile(join(member, "src/main.tsx"), "utf8")),
    );
    command(["bun", "install"], workspace, installEnv);
    command(["bun", "run", "stack", "env", "codegen"], member, installEnv);
    const loadEnv = `
      import { loadServerEnv } from "@prinpo/stack/env/server";
      await loadServerEnv({client:false});
    `;
    const assertEnv = `
      if(ENV.SERVICE_LABEL!=="shop" || ENV.APP_ORIGIN!=="https://shop.example") throw new Error("Broken server accessor");
    `;
    const checkEnv = `${loadEnv}const { ENV }=await import("./src/env-gen/server.ts");${assertEnv}`;
    const runtimeEnv = { ...installEnv, APP_ORIGIN: "https://shop.example" };
    command(["bun", "--no-env-file", "-e", checkEnv], member, runtimeEnv);
    command(
      [
        "bun",
        "run",
        "stack",
        "env",
        "run",
        "--server",
        "--",
        "bun",
        "--no-env-file",
        "-e",
        checkEnv,
      ],
      member,
      runtimeEnv,
    );
    standalone(member, 24);
    const deployed = join(root, "deployed");
    await rename(join(member, "dist/standalone"), deployed);
    command(
      [
        "bun",
        "--no-env-file",
        "-e",
        `
      ${loadEnv}
      const {app, ENV}=await import("./dist/server/src/server/app.ts");
      ${assertEnv}
      const res=await app.handle(new Request("http://localhost/api/health"));
      const health=await res.json();
      if(!health.ok || health.message!=="Hello from the workspace") throw new Error("Relocated health endpoint failed");
    `,
      ],
      deployed,
      runtimeEnv,
    );
    await access(join(deployed, "dist/client/index.html"));
    await access(join(member, "dist/client/index.html"));
    await access(join(member, "dist/server/index.js"));
    if (memberPackage.dependencies.react !== "catalog:" || files.includes("AGENTS.md"))
      throw new Error("Initializer did not inherit workspace conventions");
    command([cli, "init", "apps/api", "--backend", "--portless"], workspace, installEnv);
    const api = join(workspace, "apps/api");
    standalone(api, 15);
    await access(join(api, "dist/server/index.js"));
    if ((await readdir(join(api, "src"))).includes("index.html"))
      throw new Error("Unexpected frontend");
    command([cli, "doctor", "--workspace"], workspace, installEnv);
  } finally {
    if (registry && registry.exitCode === null && registry.signalCode === null) {
      registry.kill("SIGTERM");
      await once(registry, "exit");
    }
    await rm(root, { recursive: true, force: true });
  }
}
