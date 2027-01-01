import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { type SerializedEnvGraph, internal } from "varlock";

import { injectedEnvironment, matchesEnvironment, originalEnvironment } from "./environment";
import { type Graph, generateEnvFiles, graphAt, preflightCodegen } from "./graph";
import { serverEnvPaths } from "./paths";

export interface ServerEnvOptions {
  /** Server schema directory; defaults to env/server. */
  server?: string;
  /** Client schema directory; false supports a backend-only application. */
  client?: string | false;
}

const connectionKeys = ["HOST", "PORT", "NODE_ENV", "APP_ENV"];
const serverKeys = [...connectionKeys, "APP_ORIGIN"];

/** Preflight native CLI operations before they may run automatic code generation. */
export async function validateEnvCodegenPaths(paths: string[], profile?: string) {
  await preflightCodegen(paths, profile);
}

function connection(graph: SerializedEnvGraph) {
  const { HOST, PORT, NODE_ENV, APP_ENV } = graph.config;
  return {
    host: String(HOST.value),
    port: Number(PORT.value),
    mode: String(NODE_ENV.value),
    profile: String(APP_ENV.value),
  };
}

// Connection preflight and full initialization must agree on injected production mode.
function serverEnvironment(overrides?: NodeJS.ProcessEnv) {
  const injected = overrides ? undefined : injectedEnvironment();
  const values = overrides ?? originalEnvironment(injected);
  const runtimeValues = injected
    ? {
        ...values,
        NODE_ENV: values.NODE_ENV ?? String(injected.config.NODE_ENV?.value ?? "development"),
      }
    : values;
  const profile =
    runtimeValues.APP_ENV ?? injected?.config.APP_ENV?.value ?? runtimeValues.NODE_ENV;
  return { injected, values, runtimeValues, profile };
}

/** Resolve only connection settings, never unrelated backend credentials. */
export async function readServerConnection(
  options: { server?: string; root?: string; profile?: string; values?: NodeJS.ProcessEnv } = {},
) {
  const { runtimeValues, profile } = serverEnvironment(options.values);
  const graph = await graphAt(
    serverEnvPaths(options),
    runtimeValues,
    options.profile ?? profile,
    options.root,
  );
  await graph.resolveEnvValues(connectionKeys);
  internal.checkForConfigErrors(graph);
  return connection(graph.getSerializedGraph());
}

/** Resolve the managed backend's grace period without loading application credentials. */
export async function readJobsShutdownTimeout(
  options: { profile?: string; values?: NodeJS.ProcessEnv } = {},
) {
  const graph = await graphAt(
    serverEnvPaths(),
    options.values ?? originalEnvironment(),
    options.profile,
  );
  await graph.resolveEnvValues(["JOBS_SHUTDOWN_TIMEOUT_MS"]);
  internal.checkForConfigErrors(graph);
  return Number(graph.getSerializedGraph().config.JOBS_SHUTDOWN_TIMEOUT_MS.value);
}

async function classifyGraph(graph: Graph, publicOnly: boolean) {
  for (const item of Object.values(graph.configSchema)) {
    const decorators = [
      ...Object.values(item.effectiveDecorators),
      ...Object.values(item.effectiveDecoratorFns).flat(),
    ];
    for (const dec of decorators) {
      if (
        ["public", "sensitive", "static", "dynamic"].includes(dec.name) &&
        dec.decValueResolver &&
        !dec.decValueResolver.isStatic
      )
        throw new Error(`Value-dependent metadata on ${item.key}: classification must be literal`);
    }
    // Pinned Varlock internals: classify without resolving @required or other
    // decorators that may depend on deployment credentials. Never replace methods
    // or mark metadata resolved: normal runtime resolution must still run in full.
    const classifier = item as unknown as {
      processSensitive(): Promise<void>;
      processDynamic(): Promise<void>;
    };
    await classifier.processSensitive();
    if (item.valueResolver?.def?.impliesSensitive && !item._sensitiveExplicitlySet)
      item._isSensitive = true;
    await classifier.processDynamic();
    if (!publicOnly || item.isBuiltin) continue;
    if (item.isSensitive || !item._sensitiveExplicitlySet)
      throw new Error(
        item.isSensitive
          ? `Client configuration contains sensitive item ${item.key}; ${item.key} must explicitly declare @public`
          : `Client item ${item.key} must explicitly declare @public (or @sensitive=false)`,
      );
  }
  internal.checkForSchemaErrors(graph);
}

async function clientSnapshot(
  clientPath: string | undefined,
  values: NodeJS.ProcessEnv,
  profile?: string,
  root?: string,
) {
  let clientValues: Record<string, unknown> = {};
  let clientKeys: string[] = [];
  if (clientPath && existsSync(clientPath)) {
    const client = await graphAt([clientPath], values, profile, root);
    await classifyGraph(client, true);
    clientKeys = Object.values(client.configSchema)
      .filter((item) => !item.isBuiltin && item.isDynamic)
      .map((item) => item.key);
    await client.resolveEnvValues(clientKeys);
    internal.checkForConfigErrors(client);
    const snapshot = client.getSerializedGraph();
    clientValues = Object.fromEntries(
      clientKeys
        .filter((key) => "value" in snapshot.config[key])
        .map((key) => [key, snapshot.config[key].value]),
    );
  }
  return { clientKeys, clientValues };
}

/** Resolve public client dynamics without initializing or replacing server ENV. */
export function readClientEnv(options: { client?: string; root?: string; profile?: string } = {}) {
  const path = resolve(options.root ?? process.cwd(), options.client ?? "env/client");
  if (options.client !== undefined && !existsSync(path))
    throw new Error(`Client environment path does not exist: ${path}`);
  return clientSnapshot(path, originalEnvironment(), options.profile, options.root);
}

/** Initialize server ENV once; production also captures client values for HTML. */
async function initializeServerEnv(options: ServerEnvOptions) {
  const { injected, values, runtimeValues, profile } = serverEnvironment();
  const graph = await graphAt(serverEnvPaths(options), runtimeValues, profile);
  // Native varlock run already resolved providers. Reuse its application values;
  // resolve Stack's connection settings separately with their owned validation.
  await graph.resolveEnvValues(serverKeys);
  internal.checkForConfigErrors(graph);
  const selected = connection(graph.getSerializedGraph());
  const reuse = injected && matchesEnvironment(injected, selected.mode, selected.profile);
  if (!reuse) await graph.resolveEnvValues();
  internal.checkForConfigErrors(graph);
  const server = graph.getSerializedGraph();
  if (reuse)
    server.config = {
      ...injected.config,
      ...Object.fromEntries(serverKeys.map((key) => [key, server.config[key]])),
    };
  const settings = connection(server);
  const origin = server.config.APP_ORIGIN;
  if (!origin.value && settings.mode === "development") {
    const host = ["0.0.0.0", "::"].includes(settings.host) ? "127.0.0.1" : settings.host;
    const url = new URL("http://localhost");
    url.hostname = host.includes(":") && !host.startsWith("[") ? "[" + host + "]" : host;
    url.port = String(settings.port);
    origin.value = origin.envStr = runtimeValues._STACK_FRONTEND_ORIGIN ?? url.origin;
  }
  if (origin.value) {
    const url = new URL(String(origin.value));
    if (!["https:", "http:"].includes(url.protocol) || url.href !== url.origin + "/")
      throw new Error(
        "APP_ORIGIN must be an HTTP(S) origin without a path, credentials, query or fragment.",
      );
    origin.value = origin.envStr = url.origin;
  }
  const clientPath =
    options.client === false || settings.mode !== "production"
      ? undefined
      : resolve(options.client ?? "env/client");
  if (clientPath && typeof options.client === "string" && !existsSync(clientPath))
    throw new Error(`Client environment path does not exist: ${clientPath}`);
  const client = await clientSnapshot(clientPath, values, settings.profile);
  process.env.__VARLOCK_ENV = JSON.stringify(server);
  // Reuse this validated graph instead of loading the package's client schema.
  const previousReuse = process.env._VARLOCK_USE_INJECTED_ENV;
  process.env._VARLOCK_USE_INJECTED_ENV = "1";
  try {
    await import("varlock/auto-load");
  } finally {
    if (previousReuse === undefined) delete process.env._VARLOCK_USE_INJECTED_ENV;
    else process.env._VARLOCK_USE_INJECTED_ENV = previousReuse;
  }
  return { ...settings, ...client };
}

let startup: ReturnType<typeof initializeServerEnv> | undefined;

/** One validated configuration snapshot per server process, shared by startup callers. */
export function loadServerEnv(options: ServerEnvOptions = {}) {
  startup ??= initializeServerEnv(options);
  return startup;
}

/** Locate local logs without resolving or validating unrelated credentials. */
export async function readLogDirectory(profile?: string) {
  const values = originalEnvironment();
  const graph = await graphAt(serverEnvPaths(), values, profile);
  if (!graph.configSchema.LOG_DIR) return values.LOG_DIR ?? ".evlog/logs";
  await graph.resolveEnvValues(["LOG_DIR"]);
  internal.checkForConfigErrors(graph);
  const value = graph.getSerializedGraph().config.LOG_DIR.value;
  if (typeof value !== "string" || !value)
    throw new Error("LOG_DIR must be a nonempty directory path");
  return value;
}

/** Check client exposure metadata without resolving values (including during codegen). */
export async function validateClientEnv(paths: string[], profile?: string) {
  await classifyGraph(await graphAt(paths, originalEnvironment(), profile), true);
}

/** Validate static inputs without resolving runtime credentials or trusting snapshots. */
export async function loadStaticEnv(
  paths: string[],
  options: {
    profile?: string;
    publicOnly?: boolean;
    /** Disable code generation during read-only diagnostics. */
    generate?: boolean;
    values?: NodeJS.ProcessEnv;
    root?: string;
  } = {},
) {
  const graph = await graphAt(
    paths,
    options.values ?? originalEnvironment(),
    options.profile,
    options.root,
  );
  await classifyGraph(graph, options.publicOnly ?? false);
  const keys = Object.values(graph.configSchema)
    .filter((item) => !item.isDynamic)
    .map((item) => item.key);
  for (const key of keys) {
    for (const dep of graph.expandKeysWithTransitiveDeps([key])) {
      if (graph.configSchema[dep]?.isDynamic)
        throw new Error(`Static item ${key} depends on dynamic item ${dep}; mark ${key} @dynamic`);
    }
  }
  await graph.resolveEnvValues(keys);
  internal.checkForConfigErrors(graph);
  if (options.generate !== false) await generateEnvFiles(graph);
  return graph.getSerializedGraph();
}

/** Resolve one allow-list without loading unrelated application credentials. */
export async function selectedServerValues(keys: string[], values: NodeJS.ProcessEnv) {
  if (!keys.length) return {};
  const graph = await graphAt(serverEnvPaths(), values, values.APP_ENV);
  for (const key of keys)
    if (!Object.hasOwn(graph.configSchema, key))
      throw new Error(`Unknown devEnv server variable: ${key}`);
  await graph.resolveEnvValues(keys);
  internal.checkForConfigErrors(graph);
  const { config } = graph.getSerializedGraph();
  return Object.fromEntries(
    keys.map((key) => {
      const { envStr, value } = config[key];
      return [key, envStr ?? (value == null ? undefined : String(value))];
    }),
  );
}
