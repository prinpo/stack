import { defineCommand, showUsage } from "citty";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { buildManifestVersion } from "../build-manifest";
import { readStackConfig } from "../config/load";
import { serverEnvPaths } from "../env/paths";
import { loadStaticEnv } from "../env/server";
import { readPages } from "../static/manifest";
import { collectBrowserModules } from "./browser-candidates";
import { analyzeStandalone, buildInputs, parseBudget, printAnalysis } from "./build-analysis";
import { compressClient } from "./compress-client";
import { buildDatabase } from "./database-build";
import { frontendArguments, frontendEnvironment } from "./frontend";
import { environment, profileArgs, takeOptions } from "./options";
import { type BuildResult, buildSummary, heading, intro } from "./output";
import { prerender } from "./prerender";
import { capabilities, outputs } from "./project";
import { buildRuntime } from "./runtime-build";
import { runLifecycleScript } from "./scripts";
import { packageStandalone } from "./standalone";
import { runBunStatus } from "./tools";
import { verifyBuild } from "./verify";

const flags = {
  standalone: "Package a verified relocatable Bun runtime in dist/standalone",
  "standalone-full": "Keep all Stack runtime dependencies in the standalone package",
  "strict-tracing": "Fail on any automatic fallback to the full Stack runtime",
  analyze: "Explain the contents of the standalone package",
  inputs: "List build inputs without building or running hooks",
  json: "Write a machine-readable report to stdout",
};
const limits = {
  "max-size": "Maximum standalone package size (e.g. 150MB)",
  "max-browser-size": "Maximum browser directory size including compressed variants",
};

const command = defineCommand({
  meta: {
    name: "build",
    description: "Build detected capabilities without deployment credentials",
  },
  args: {
    ...profileArgs,
    ...Object.fromEntries(
      Object.entries(flags).map(([key, description]) => [
        key,
        { type: "boolean" as const, description },
      ]),
    ),
    ...Object.fromEntries(
      Object.entries(limits).map(([key, description]) => [
        key,
        { type: "string" as const, description },
      ]),
    ),
  },
  async run({ rawArgs }) {
    if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
      await showUsage(command, { meta: { name: "stack" } });
      return;
    }
    if (rawArgs.includes("--json")) return jsonBuild(rawArgs);
    await build(rawArgs);
  },
});
export default command;

// A user's config, native tools and lifecycle scripts can all write to stdout.
// Give the report its own channel so scripts need no special JSON mode.
async function jsonBuild(args: string[]) {
  const child = spawn(process.execPath, ["--no-env-file", import.meta.path, ...args], {
    stdio: ["inherit", 2, 2, "ipc"],
  });
  const interrupt = () => child.kill("SIGINT");
  const terminate = () => child.kill("SIGTERM");
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  try {
    let report: unknown;
    child.on("message", (value) => {
      report = value;
    });
    const status = await new Promise<number>((done, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => done(code ?? (signal === "SIGINT" ? 130 : 143)));
    });
    process.exitCode = status || (report ? 0 : 1);
    console.log(JSON.stringify(report ?? { ok: false, status: process.exitCode }));
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  }
}

if (import.meta.main) {
  try {
    const report = await build(process.argv.slice(2));
    if (report) process.send?.(report);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

async function measureOutput(directory: string) {
  let bytes = 0;
  let files = 0;
  // Bun's recursive readdir also descends into linked package directories.
  // Walk physical directories only, counting each installed copy once.
  async function visit(path: string) {
    const entries = await readdir(path, { withFileTypes: true });
    await Promise.all(
      entries.map(async (entry) => {
        const file = join(path, entry.name);
        if (entry.isDirectory()) return visit(file);
        if (entry.isFile()) {
          const { size } = await stat(file);
          bytes += size;
          files++;
        }
      }),
    );
  }
  await visit(directory);
  return { bytes, files };
}

async function build(rawArgs: string[]) {
  const { values, rest } = takeOptions(
    rawArgs,
    ["env", ...Object.keys(limits)],
    Object.keys(flags),
  );
  if (rest.length) throw new Error(`Unexpected arguments: ${rest.join(" ")}`);
  if (values.inputs) {
    if (Object.keys(values).some((key) => key !== "inputs" && key !== "json"))
      throw new Error("--inputs only supports --json.");
    const inputs = await buildInputs();
    if (!values.json) console.log(JSON.stringify(inputs, null, 2));
    return inputs;
  }
  const standalone = !!(values.standalone || values["standalone-full"]);
  if (!standalone && (values.analyze || values["strict-tracing"] || values["max-size"]))
    throw new Error("--analyze, --strict-tracing and --max-size require --standalone.");
  if (values["standalone-full"] && values["strict-tracing"])
    throw new Error("--strict-tracing is incompatible with --standalone-full.");
  const budget = (key: string) =>
    typeof values[key] === "string" ? parseBudget(values[key]) : undefined;
  const maxSize = budget("max-size");
  const maxBrowser = budget("max-browser-size");
  const env = environment(typeof values.env === "string" ? values.env : undefined, "production");
  const started = performance.now();
  intro("build", env.APP_ENV);
  await rm(outputs.manifest, { force: true });
  await rm("dist/standalone", { recursive: true, force: true });
  const { config } = await readStackConfig();
  const preStatus = await runLifecycleScript(config.scripts?.build?.pre, "build pre", env);
  if (preStatus) {
    process.exitCode = preStatus;
    return;
  }
  await Promise.all(
    [outputs.client, outputs.server, "dist/database"].map((path) =>
      rm(path, { recursive: true, force: true }),
    ),
  );
  const app = capabilities(config);
  const outputsBuilt: Omit<BuildResult, "bytes">[] = [];
  const databaseStarted = performance.now();
  const database = await buildDatabase(env, config.database);
  if (database)
    outputsBuilt.push({
      area: "database",
      directory: "dist/database",
      milliseconds: performance.now() - databaseStarted,
    });
  let generated: Awaited<ReturnType<typeof prerender>> | undefined;
  let browserRoots: Set<string> | undefined;
  if (app.frontend) {
    const frontendStarted = performance.now();
    heading("frontend", "Building browser assets");
    if (existsSync("env/client"))
      await loadStaticEnv(["env/client"], {
        values: env,
        profile: env.APP_ENV,
        publicOnly: true,
      });
    const { roots, status } = await collectBrowserModules(!!values.analyze, (directory) =>
      runBunStatus(
        [
          ...frontendArguments("build"),
          "--outDir",
          resolve(outputs.client),
          "--manifest",
          ".vite/stack.json",
        ],
        {
          ...frontendEnvironment(env),
          _STACK_PRERENDER: config.prerender ? "1" : undefined,
          _STACK_BROWSER_GRAPH: directory,
        },
        "inherit",
        "frontend",
      ),
    );
    if (status) {
      process.exitCode = status;
      return;
    }
    browserRoots = roots;
    if (config.prerender) {
      heading("frontend", "Generating static pages");
      generated = await prerender(env);
      heading(
        "frontend",
        `Generated ${generated.pages.length} pages and ${Object.keys(generated.redirects).length} redirects`,
      );
    }
    const milliseconds = performance.now() - frontendStarted;
    outputsBuilt.push({
      area: "frontend",
      directory: outputs.client,
      milliseconds,
    });
  }
  const { worker } = app;
  if (
    app.backend ||
    worker ||
    Object.keys(config.standalone?.entries ?? {}).length ||
    config.standalone?.assets?.length
  ) {
    const backendStarted = performance.now();
    const area = !app.backend && worker ? "worker" : "backend";
    heading(area, "Packaging Bun runtime modules");
    if (!database) await loadStaticEnv(serverEnvPaths(), { values: env, profile: env.APP_ENV });
    await buildRuntime(app.backend, worker, config.standalone);
    const milliseconds = performance.now() - backendStarted;
    outputsBuilt.push({
      area,
      directory: outputs.server,
      milliseconds,
    });
  }
  const postStatus = await runLifecycleScript(config.scripts?.build?.post, "build post", env);
  if (postStatus) {
    process.exitCode = postStatus;
    return;
  }
  if (app.frontend) {
    const start = performance.now();
    if (generated) readPages(outputs.client, true);
    await compressClient(outputs.client);
    outputsBuilt.find((result) => result.area === "frontend")!.milliseconds +=
      performance.now() - start;
  }
  await mkdir("dist", { recursive: true });
  const manifest =
    JSON.stringify({
      version: buildManifestVersion,
      ...app,
      database,
      config: {
        prerender: config.prerender,
        standalone: config.standalone,
        database: config.database === "external" ? "external" : "managed",
        scripts: { start: config.scripts?.start, worker: config.scripts?.worker },
      },
    }) + "\n";
  const results = await Promise.all(
    outputsBuilt.map(async (result) => ({
      ...result,
      ...(await measureOutput(result.directory)),
    })),
  );
  const browser = results.find((result) => result.area === "frontend");
  if (maxBrowser !== undefined) {
    if (!browser) throw new Error("--max-browser-size requires a frontend.");
    if (browser.bytes > maxBrowser)
      throw new Error(`Browser size ${browser.bytes} exceeds budget of ${maxBrowser} bytes.`);
  }
  const deploy = async () => {
    heading("standalone", "Packaging Bun runtime in dist/standalone");
    const directory = "dist/standalone";
    const start = performance.now();
    const { browserCandidates, ...details } = await packageStandalone(manifest, {
      browserRoots,
      migrations: !!database,
      full: !!values["standalone-full"],
      strict: !!values["strict-tracing"],
      startupScripts: !!(config.scripts?.start?.pre || config.scripts?.worker?.pre),
    });
    const verifyStarted = performance.now();
    const runtimePackages = await verifyBuild(resolve(directory));
    const verifyMs = performance.now() - verifyStarted;
    const { bytes, files } = await measureOutput(directory);
    if (maxSize !== undefined && bytes > maxSize)
      throw new Error(`Standalone size ${bytes} exceeds budget of ${maxSize} bytes.`);
    const analysis = values.analyze
      ? await analyzeStandalone(directory, browserCandidates, runtimePackages)
      : undefined;
    return {
      ...details,
      directory,
      bytes,
      files,
      milliseconds: performance.now() - start,
      verifyMs,
      analysis,
    };
  };
  try {
    const deployment = standalone ? await deploy() : undefined;
    await writeFile(outputs.manifest, manifest);
    const milliseconds = performance.now() - started;
    const profile = env.APP_ENV ?? "production";
    if (!values.json) {
      buildSummary(results, milliseconds, profile, deployment?.bytes);
      if (deployment) {
        console.log(
          `  Packaging ${Math.round(deployment.milliseconds)} ms · ${deployment.files} files · ${deployment.packages} packages · trace ${Math.round(deployment.traceMs)} ms · copy ${Math.round(deployment.copyMs)} ms · verify ${Math.round(deployment.verifyMs)} ms`,
        );
        if (deployment.analysis) printAnalysis(deployment.analysis);
      }
    }
    return {
      ok: true,
      profile,
      results,
      milliseconds,
      prerender: generated,
      standalone: deployment,
    };
  } catch (error) {
    await rm("dist/standalone", { recursive: true, force: true });
    throw error;
  }
}
