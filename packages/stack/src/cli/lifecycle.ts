import type { ChildProcess } from "node:child_process";

import { defineCommand, showUsage } from "citty";
import { existsSync, watch } from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import type { StackConfig } from "../config/schema";

import { devAuthFile } from "../auth/dev-socket";
import { readBuildManifest } from "../build-manifest";
import { readStackConfig } from "../config/load";
import { builtDatabase } from "../database/files";
import { migrateDevelopmentDatabase } from "../database/startup";
import { readJobsShutdownTimeout, selectedServerValues } from "../env/server";
import { jobsCleanupTimeoutMs } from "../jobs/lifecycle";
import { sessionCompose } from "./compose";
import { frontendArguments, frontendEnvironment } from "./frontend";
import { portlessOrigin, sessionListeners } from "./listeners";
import { environment, profileArgs, takeOptions } from "./options";
import { type Area, intro, restartNotice } from "./output";
import {
  builtHttpEntry,
  builtWorkerEntry,
  capabilities,
  dashboardSettings,
  inspectCompose,
  isFile,
  workerEntry,
} from "./project";
import { runtimeInputs } from "./runtime-graph";
import { runLifecycleScript } from "./scripts";
import { spawnBun, stop } from "./tools";
import { type Member, dependenciesOf, localDependencies } from "./workspace";

function lifecycleCommand(
  name: string,
  description: string,
  action: (env: NodeJS.ProcessEnv) => Promise<void>,
) {
  const mode = name === "dev" ? "development" : "production";
  const defaultProfile = name === "preview" ? "development" : mode;
  const command = defineCommand({
    meta: { name, description },
    args: {
      ...(name === "dev" && {
        workspace: {
          type: "boolean" as const,
          description: "Run Stack applications in this workspace",
        },
        filter: {
          type: "string" as const,
          description: "Comma-separated workspace application names",
        },
        json: {
          type: "boolean" as const,
          description: "Emit workspace lifecycle events as JSON lines",
        },
      }),
      env: {
        ...profileArgs.env,
        description: `Environment profile (defaults to APP_ENV or ${defaultProfile})`,
      },
    },
    async run({ rawArgs }) {
      if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
        await showUsage(command, { meta: { name: "stack" } });
        return;
      }
      if (name === "dev" && rawArgs.includes("--workspace")) {
        const { workspaceDev } = await import("./workspace-dev");
        return workspaceDev(rawArgs);
      }
      const { values, rest } = takeOptions(rawArgs, ["env"]);
      if (rest.length) throw new Error(`Unexpected arguments: ${rest.join(" ")}`);
      await action(
        environment(typeof values.env === "string" ? values.env : undefined, mode, defaultProfile),
      );
    },
  });
  return command;
}

export const start = lifecycleCommand(
  "start",
  "Run the built HTTP server in production",
  async (env) => {
    const manifest = readBuildManifest();
    const entry = builtHttpEntry(manifest);
    builtDatabase(manifest);
    const status = await runLifecycleScript(
      manifest.config.scripts?.start?.pre,
      "start pre",
      env,
      undefined,
      manifest.config.standalone,
    );
    if (status) {
      process.exitCode = status;
      return;
    }
    const startup = {
      ...env,
      _SERVE_CLIENT: manifest.frontend ? "1" : "0",
      _STACK_DATABASE_BUILT: "1",
    };
    const inherited = Object.fromEntries(
      Object.entries(startup).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
    process.execve!(process.execPath, [process.execPath, "--no-env-file", entry], inherited);
  },
);

type LocalCommand = { area: Area; args: string[]; waitForHttp?: boolean };
type WorkspaceSession = import("./workspace-session").WorkspaceSession;

function developmentCommands(
  app: ReturnType<typeof capabilities>,
  managedWatch: boolean,
  workspace?: WorkspaceSession,
) {
  const commands: LocalCommand[] = [];
  if (app.worker)
    commands.push({
      area: "worker",
      args: workspace
        ? [resolve(import.meta.dir, "workspace-worker.ts"), resolve(workerEntry)]
        : [workerEntry],
    });
  if (app.backend)
    commands.push({
      area: "backend",
      args: [
        ...(managedWatch ? [] : ["--watch", "--no-clear-screen"]),
        "--preload",
        fileURLToPath(new URL("../browser-log/preload.ts", import.meta.url)),
        ...(isFile(devAuthFile)
          ? ["--preload", fileURLToPath(new URL("../auth/dev-login.ts", import.meta.url))]
          : []),
        "src/server/index.ts",
      ],
    });
  if (app.frontend)
    commands.push({
      area: "frontend",
      args: [...frontendArguments("dev"), "--clearScreen", "false"],
    });
  return commands;
}

function previewCommands(app: ReturnType<typeof readBuildManifest>) {
  const commands: LocalCommand[] = [];
  const database = builtDatabase(app);
  const http = app.frontend || app.backend;
  if (http) {
    const entry = builtHttpEntry(app);
    commands.push({
      area: app.backend ? "backend" : "frontend",
      args: app.worker
        ? [
            fileURLToPath(new URL("./preview-http.ts", import.meta.url)),
            ...(app.backend ? [resolve(entry)] : []),
          ]
        : [entry],
      waitForHttp: app.worker,
    });
  }
  if (app.worker)
    commands.push({
      area: "worker",
      args: [
        ...(!http && database
          ? ["--preload", fileURLToPath(new URL("./preview-migrate.ts", import.meta.url))]
          : []),
        builtWorkerEntry(app),
      ],
    });
  return commands;
}

export const dev = lifecycleCommand(
  "dev",
  "Run detected capabilities with native code watching",
  (env) => developmentSession(env),
);

export async function developmentSession(env: NodeJS.ProcessEnv, workspace?: WorkspaceSession) {
  const { config } = await readStackConfig();
  const app = capabilities(config);
  const packages = app.backend || app.worker ? localDependencies() : [];
  const commands = developmentCommands(
    app,
    !!workspace || app.worker || packages.length > 0,
    workspace,
  );
  return localSession("dev", env, app, commands, config, packages, workspace);
}

export const preview = lifecycleCommand(
  "preview",
  "Run the last build locally with preview services and workers",
  async (env) => {
    const app = readBuildManifest();
    const { config } = await readStackConfig();
    return localSession("preview", env, app, previewCommands(app), config);
  },
);

async function localSession(
  mode: "dev" | "preview",
  env: NodeJS.ProcessEnv,
  app: ReturnType<typeof capabilities>,
  commands: LocalCommand[],
  config: StackConfig,
  packages: Member[] = [],
  workspace?: WorkspaceSession,
) {
  const watching = mode === "dev";
  const dashboard = dashboardSettings(config, mode);
  if (dashboard && !/^(prod|production)$/i.test(env.APP_ENV ?? ""))
    commands.push({
      area: "dashboard",
      args: [
        fileURLToPath(new URL("./jobs-dashboard/session.ts", import.meta.url)),
        ...(dashboard.actions ? ["--actions"] : []),
        ...(dashboard.payloads ? ["--payloads"] : []),
      ],
    });
  const origin = watching && (app.frontend || app.backend) ? portlessOrigin(env) : undefined;
  intro(mode, env.APP_ENV);
  if (origin) {
    env.APP_ORIGIN ??= origin.url;
    console.log(`Portless → ${origin.url}`);
  }
  let ports = new DisposableStack();
  let listeners: Awaited<ReturnType<typeof sessionListeners>>;
  const selectListeners = () =>
    workspace
      ? workspace.listeners(ports, app, env, origin)
      : sessionListeners(ports, app, env, watching, origin);
  let children: ChildProcess[] = [];
  const areas = new WeakMap<ChildProcess, Area>();
  const gracePeriods = new WeakMap<ChildProcess, number>();
  const stopChild = (child: ChildProcess) =>
    stop(child, "SIGTERM", gracePeriods.get(child) ?? 2000, app.worker && gracePeriods.has(child));
  const stopChildren = async (previous: ChildProcess[]) => {
    // HTTP requests already waiting for jobs can finish while the worker is available.
    await Promise.all(previous.filter((child) => areas.get(child) !== "worker").map(stopChild));
    await Promise.all(previous.filter((child) => areas.get(child) === "worker").map(stopChild));
  };
  const selected = watching ? config.devEnv : undefined;
  const composeKeys = inspectCompose(mode, config.compose?.[mode]).enabled
    ? (selected?.compose ?? [])
    : [];
  const scripts = config.scripts?.[mode];
  const scriptKeys = scripts?.pre || scripts?.post ? (selected?.scripts ?? []) : [];
  const values = await selectedServerValues([...new Set([...composeKeys, ...scriptKeys])], env);
  const pick = (keys: string[]) => Object.fromEntries(keys.map((key) => [key, values[key]]));
  const scriptEnv = { ...env, ...pick(scriptKeys) };
  const compose = sessionCompose(mode, config.compose?.[mode], {
    ...process.env,
    ...pick(composeKeys),
  });
  const cancellation = new AbortController();
  let postCancellation: AbortController | undefined;
  let runPost = false;
  let launched = false;
  let closing = false;
  let finish!: (status: number) => void;
  const completed = new Promise<number>((done) => {
    finish = done;
  });
  const close = (status: number) => {
    if (!closing) {
      closing = true;
      workspace?.stopping();
      cancellation.abort(status);
      finish(status);
    }
  };
  const managedWatch = (workspace && app.backend) || app.worker || packages.length > 0;
  let runtimePackages = new Set(packages.map((pkg) => pkg.dir));
  let imports: Set<string> | undefined;
  const launch = async (targets = commands) => {
    const grace =
      app.backend || app.worker
        ? await readJobsShutdownTimeout({ profile: env.APP_ENV, values: env })
        : 0;
    if (watching && managedWatch) {
      // If the graph is incomplete, watch all source and let Bun report startup errors.
      const runtime = await runtimeInputs(app.backend, app.worker, "development").catch(
        () => undefined,
      );
      const edges = runtime && Object.values(runtime.inputs).flatMap((input) => input.imports);
      const direct = packages.filter(
        (pkg) =>
          !edges ||
          edges.some(
            (edge) =>
              edge.path === pkg.name ||
              edge.path.startsWith(pkg.name + "/") ||
              resolve(edge.path).startsWith(pkg.dir + sep),
          ),
      );
      runtimePackages = new Set(
        direct.flatMap((pkg) => [pkg, ...dependenciesOf(pkg, packages)]).map((pkg) => pkg.dir),
      );
      imports = runtime?.files;
    }
    if (closing) return;
    launched = true;
    const sessionEnv = {
      ...env,
      ...listeners.overrides,
      _STACK_LOCAL_SESSION: "1",
      ...(!watching && { _STACK_DATABASE_BUILT: "1", _SERVE_CLIENT: app.frontend ? "1" : "0" }),
    };
    for (const command of targets) {
      const child = spawnBun(
        command.area === "frontend" ? [...command.args, ...listeners.frontendArgs] : command.args,
        watching && command.area === "frontend" ? frontendEnvironment(sessionEnv) : sessionEnv,
        "inherit",
        command.area,
        command.area !== "dashboard" &&
          (watching || command.area === "backend" || command.waitForHttp),
      );
      children.push(child);
      areas.set(child, command.area);
      workspace?.observe(command.area, child);
      if (command.area === "dashboard") {
        // The optional observer must never take down the application.
        child.once("error", (error) => console.error(`[dashboard] ${error.message}`));
        child.once("exit", () => {
          children = children.filter((other) => other !== child);
        });
        continue;
      }
      if (!watching || command.area !== "frontend")
        gracePeriods.set(child, Math.min(2_147_483_647, grace + jobsCleanupTimeoutMs));
      if (watching && command.area === "backend")
        child.on("message", (message) => {
          if (
            message &&
            typeof message === "object" &&
            "type" in message &&
            message.type === "stack:browser-log"
          )
            for (const receiver of children)
              if (receiver !== child && receiver.connected) receiver.send(message, () => {});
        });
      child.once("error", (error) => {
        console.error(error.message);
        close(1);
      });
      child.once("exit", (code) => {
        if (children.includes(child)) close(code || 1);
      });
      if (command.waitForHttp) {
        const ready = Promise.withResolvers<void>();
        const onReady = (message: unknown) => {
          if (message === "stack:http-ready") ready.resolve();
        };
        child.on("message", onReady);
        await Promise.race([ready.promise, completed]);
        child.off("message", onReady);
        if (closing) return;
      }
    }
  };
  const signalSession = (status: number) => {
    postCancellation?.abort(status);
    close(status);
  };
  const interrupt = () => signalSession(130);
  const terminate = () => signalSession(143);
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  let restarting = Promise.resolve();
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let restartFrontend = false;
  const directories = watching
    ? [
        ...((app.backend || app.worker) && existsSync("env/server") ? ["env/server"] : []),
        ...(managedWatch ? ["src", ...packages.map((pkg) => pkg.dir)] : []),
      ]
    : [];
  const watchers = directories.map((directory) =>
    watch(directory, { recursive: true }, (_, file) => {
      const changedPath = file ? join(directory, file) : directory;
      const shared = directory !== "src" && directory !== "env/server";
      if (
        shared &&
        (!runtimePackages.has(directory) ||
          file
            ?.split(sep)
            .some((part) => ["node_modules", ".git", "dist", "coverage", ".turbo"].includes(part)))
      )
        return;
      const sourceEdit = directory === "src";
      if (
        sourceEdit &&
        file &&
        file.split(sep)[0] !== "server" &&
        imports &&
        !imports.has(resolve(changedPath))
      )
        return;
      if (!sourceEdit && !shared) restartFrontend = true;
      clearTimeout(debounce);
      debounce = setTimeout(() => {
        const fullRestart = restartFrontend;
        restartFrontend = false;
        restarting = restarting
          .then(async () => {
            if (closing || !launched) return;
            // Keep the private dashboard link valid across ordinary code edits.
            const restart = (area?: Area) =>
              fullRestart || (area !== "frontend" && area !== "dashboard");
            const previous = children.filter((child) => restart(areas.get(child)));
            workspace?.restarting(changedPath, previous);
            children = children.filter((child) => !previous.includes(child));
            await stopChildren(previous);
            if (!closing && launched) {
              restartNotice(changedPath, commands.length > 1);
              if (fullRestart && !origin) {
                ports.dispose();
                ports = new DisposableStack();
                listeners = await selectListeners();
              }
              await launch(commands.filter((command) => restart(command.area)));
            }
          })
          .catch((error) => {
            console.error(error);
            close(1);
          });
      }, 100);
    }),
  );
  for (const watcher of watchers)
    watcher.on("error", (error) => {
      console.error(error.message);
      close(1);
    });
  try {
    const startupStatus = await compose.start(cancellation.signal);
    if (!startupStatus && !closing && watching)
      await migrateDevelopmentDatabase(config.database, env);
    if (startupStatus !== 0 || closing) {
      process.exitCode = startupStatus || Number(cancellation.signal.reason);
      return;
    }
    runPost = true;
    const preStatus = await runLifecycleScript(
      scripts?.pre,
      `${mode} pre`,
      scriptEnv,
      cancellation.signal,
    );
    if (preStatus) close(preStatus);
    if (!closing) listeners = await selectListeners();
    if (!closing) await launch();
    process.exitCode = await completed;
  } catch (error) {
    process.exitCode ||= 1;
    throw error;
  } finally {
    try {
      workspace?.stopping();
      clearTimeout(debounce);
      for (const watcher of watchers) watcher.close();
      await restarting;
      await stopChildren(children);
      ports.dispose();
      if (runPost && scripts?.post) {
        postCancellation = new AbortController();
        const status = await runLifecycleScript(
          scripts.post,
          `${mode} post`,
          scriptEnv,
          postCancellation.signal,
        );
        process.exitCode ||= status;
      }
    } finally {
      try {
        const status = await compose.stop();
        if (status) {
          console.error(`Failed to stop ${watching ? "development" : "preview"} Compose services.`);
          process.exitCode ||= status;
        }
      } finally {
        process.off("SIGINT", interrupt);
        process.off("SIGTERM", terminate);
      }
    }
  }
}
