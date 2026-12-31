import { type ChildProcess, spawn } from "node:child_process";
import { constants } from "node:os";
import { delimiter, join, relative } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

import { originalEnvironment } from "../env/environment";
import { frontendEntry } from "../project-layout";
import { portlessOrigin } from "./listeners";
import { labeledEnvironment } from "./output";
import { isFile, workerEntry } from "./project";
import { requirements, workspaceMembers, workspaceRoot } from "./workspace";

function applications(filters: string[]) {
  const workspace = workspaceRoot();
  if (!workspace) throw new Error("Run stack dev --workspace in a Bun workspace.");
  const names = new Set(filters.flatMap((list) => list.split(",").map((name) => name.trim())));
  if (names.has("")) throw new Error("--filter requires comma-separated application names.");
  const found = new Set<string>();
  const routes = new Set<string>();
  const apps = [];
  for (const { dir, name, manifest } of workspaceMembers(workspace)) {
    if (names.size && !names.has(name)) continue;
    if (!requirements(manifest)["@prinpo/stack"]) continue;
    const http = [frontendEntry, "src/server/index.ts"].some((file) => isFile(join(dir, file)));
    if (!http && !isFile(join(dir, workerEntry))) continue;
    if (found.has(name)) throw new Error(`Duplicate workspace application name: ${name}`);
    found.add(name);
    // Recognize the initializer and documented short form without evaluating shell scripts.
    const route =
      http &&
      manifest.scripts?.dev
        ?.trim()
        .match(/^portless\s+(?:--name\s+)?([\w.-]+)\s+stack\s+dev$/)?.[1];
    if (route) {
      if (routes.has(route.toLowerCase())) throw new Error(`Duplicate Portless name: ${route}`);
      routes.add(route.toLowerCase());
    }
    apps.push({ dir, name, path: relative(workspace.root, dir), route, http });
  }
  const missing = [...names].filter((name) => !found.has(name));
  if (missing.length) throw new Error(`Unknown workspace application: ${missing.join(", ")}`);
  if (!apps.length) throw new Error("No Stack applications found in this workspace.");
  return { apps, root: workspace.root };
}

/** One child per application isolates config loading, process.env, watchers and shutdown. */
export async function workspaceDev(rawArgs: string[]): Promise<void> {
  const { values } = parseArgs({
    args: rawArgs,
    options: {
      workspace: { type: "boolean" },
      json: { type: "boolean" },
      env: { type: "string" },
      filter: { type: "string", multiple: true },
    },
  });
  const { apps, root } = applications(values.filter ?? []);
  if (values.env === "") throw new Error("--env requires a value");
  // Each member resolves its own profile. Do not copy a caller's injected application
  // values or add Stack's profile defaults to Compose's inherited environment.
  const env = labeledEnvironment(originalEnvironment());
  delete env._VARLOCK_USE_INJECTED_ENV;
  delete env._VARLOCK_USE_FROZEN_ENV;
  const portless = portlessOrigin(env);
  if (portless && apps.filter((app) => app.http).length > 1)
    throw new Error(
      "One Portless listener cannot serve multiple applications. Use --filter or set a Portless name per app.",
    );
  const sessions = new Set<ChildProcess>();
  let status: number | undefined;
  function shutdown(code: number, signal: NodeJS.Signals) {
    status ??= code;
    for (const child of sessions) child.kill(signal);
  }
  const interrupt = () => shutdown(130, "SIGINT");
  const terminate = () => shutdown(143, "SIGTERM");
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);

  async function run({ dir, name, path, route }: (typeof apps)[number]) {
    const report = (
      event: string,
      details: { area?: string; origin?: string; code?: number } = {},
    ) => {
      if (values.json) console.log(JSON.stringify({ app: name, path, event, ...details }));
      else {
        const code = details.code == null ? undefined : `(${details.code})`;
        console.log(
          [`[${name}]`, details.area, event, details.origin, code].filter(Boolean).join(" "),
        );
      }
    };
    const prefix = "stack:" + crypto.randomUUID() + ":";
    const args = [process.execPath, "--no-env-file", join(import.meta.dir, "workspace-session.ts")];
    if (values.env) args.push(values.env);
    if (route && !portless) args.unshift("portless", "--name", route);
    const child = spawn(args[0], args.slice(1), {
      cwd: dir,
      env: {
        ...env,
        PWD: dir,
        PATH: [join(dir, "node_modules/.bin"), join(root, "node_modules/.bin"), env.PATH].join(
          delimiter,
        ),
        _STACK_WORKSPACE_EVENT: prefix,
      },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    sessions.add(child);
    report("starting");
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream, crlfDelay: Infinity, terminal: false }).on(
        "line",
        (line) => {
          if (stream === child.stdout && line.startsWith(prefix)) {
            const { event, ...data } = JSON.parse(line.slice(prefix.length));
            report(event, data);
          } else if (line) {
            const target = values.json || stream === child.stderr ? process.stderr : process.stdout;
            target.write(`[${name}] ${line}\n`);
          }
        },
      );
    }
    const code = await new Promise<number>((done) => {
      child.once("error", (error) => {
        console.error(`[${name}] ${error.message}`);
        done(1);
      });
      child.once("close", (exit, signal) =>
        done(exit ?? (signal ? 128 + constants.signals[signal] : 1)),
      );
    });
    sessions.delete(child);
    report("stopped", { code });
    if (status === undefined) shutdown(code || 1, "SIGTERM");
  }
  try {
    await Promise.all(
      apps.map((app) =>
        run(app).catch((error) => {
          console.error(`[${app.name}] ${error instanceof Error ? error.message : String(error)}`);
          shutdown(1, "SIGTERM");
        }),
      ),
    );
    process.exitCode = status ?? 1;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  }
}
