import { cancel, intro, isCancel, log, multiselect, outro, text } from "@clack/prompts";
import { defineCommand, showUsage } from "citty";
import { spawn } from "node:child_process";
import { lstat, mkdir } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import { stopProcessGroup } from "../processes";
import { type AppKind, projectDependencies } from "./init/dependencies";
import { writeProject } from "./init/project";
import { workspaceRoot } from "./workspace";

function validateName(name: string) {
  if (
    name.length > 214 ||
    !/^[a-z0-9][a-z0-9._-]*$/.test(name) ||
    ["node_modules", "favicon.ico"].includes(name)
  )
    return "Use a lowercase, unscoped npm package name without path separators.";
}

async function destination(path: string, portless: boolean) {
  const parts = path.split("/");
  for (const part of parts) {
    const invalid = validateName(part);
    if (invalid) return invalid;
  }
  const name = basename(path);
  if (portless && !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name))
    return "Use a single DNS label for --portless (up to 63 letters, digits or internal hyphens).";

  const directory = resolve(path);
  const workspace = workspaceRoot(directory);
  if (!workspace && parts.length > 1)
    return "Use a project name or a path matched by your package.json workspaces.";
  // Never follow a symlink out of the selected workspace.
  let current = process.cwd();
  for (const part of parts) {
    current = resolve(current, part);
    try {
      const entry = await lstat(current);
      if (current === directory) return `Destination already exists: ${path}`;
      if (!entry.isDirectory()) return `Expected a directory: ${current}`;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") break;
      throw error;
    }
  }
  return { name, directory, workspace };
}

function parseOptions(rawArgs: string[]) {
  let name: string | undefined;
  let kind: AppKind | undefined;
  let portless = false;
  let noEditor = false;
  const editors: Array<"zed" | "vscode"> = [];
  for (let index = 0; index < rawArgs.length; index++) {
    const value = rawArgs[index]!;
    if (value === "--frontend" || value === "--backend" || value === "--fullstack") {
      if (kind) throw new Error("Choose one of --frontend, --backend or --fullstack.");
      kind = value.slice(2) as AppKind;
    } else if (value === "--portless") portless = true;
    else if (value === "--no-editor") noEditor = true;
    else if (value === "--editor" || value.startsWith("--editor=")) {
      const editor = value === "--editor" ? rawArgs[++index] : value.slice("--editor=".length);
      if (editor !== "zed" && editor !== "vscode")
        throw new Error("Unknown editor. Use --editor zed, --editor vscode, or --no-editor.");
      if (!editors.includes(editor)) editors.push(editor);
    } else if (value.startsWith("-"))
      throw new Error(`Unknown option ${value}. Use stack init --help.`);
    else if (name) throw new Error("Supply one project name. Use stack init --help.");
    else name = value;
  }
  if (noEditor && editors.length) throw new Error("--editor and --no-editor cannot be combined.");
  return {
    name,
    kind: kind ?? "frontend",
    portless,
    editors,
    editorSpecified: noEditor || editors.length > 0,
  };
}

const command = defineCommand({
  meta: { description: "Initialize a Stack application" },
  args: {
    name: {
      type: "positional",
      required: false,
      description: "New project name or workspace path (apps/my-app)",
    },
    frontend: { type: "boolean", description: "TanStack Router frontend (default)" },
    backend: { type: "boolean", description: "HTTP API only" },
    fullstack: { type: "boolean", description: "Frontend with a same-origin API" },
    portless: {
      type: "boolean",
      description: "Generate a named Portless dev script (install Portless separately)",
    },
    editor: { type: "string", description: "Generate zed or vscode settings; repeat for both" },
    "no-editor": { type: "boolean", description: "Skip editor settings" },
  },
  async run({ rawArgs }) {
    if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
      await showUsage(command, { meta: { name: "stack" } });
      return;
    }
    const options = parseOptions(rawArgs);
    const interactive = !!process.stdin.isTTY && !!process.stdout.isTTY && !process.env.CI;
    if (!options.name) {
      if (!interactive)
        throw new Error("A project name is required. Use stack init my-app --no-editor.");
      intro("Create a Stack project");
      const name = await text({
        message: "Project name or workspace path",
        validate: async (value) => {
          const result = await destination(value ?? "", options.portless);
          if (typeof result === "string") return result;
        },
      });
      if (isCancel(name)) {
        cancel("Initialization cancelled.");
        process.exitCode = 130;
        return;
      }
      options.name = name;
    }
    const project = await destination(options.name, options.portless);
    if (typeof project === "string") throw new Error(project);
    const { directory, workspace } = project;
    const pins = projectDependencies(project.name, options.kind, workspace);
    if (interactive && !workspace && !options.editorSpecified) {
      const editors = await multiselect({
        message: "Editors (Space to select, Enter to continue; leave empty to skip)",
        options: [
          { value: "zed" as const, label: "Zed" },
          { value: "vscode" as const, label: "VS Code" },
        ],
        initialValues: [],
        required: false,
      });
      if (isCancel(editors)) {
        cancel("Initialization cancelled.");
        process.exitCode = 130;
        return;
      }
      options.editors = editors;
    }
    if (!workspace && !Bun.which("git"))
      throw new Error("Git is required to initialize a project. Install Git and retry.");
    if (workspace) await mkdir(dirname(directory), { recursive: true });
    // Exclusive creation also protects against a destination appearing during prompting.
    await mkdir(directory);
    let recovery = "bun install";
    try {
      await writeProject({
        ...project,
        workspace: workspace?.root,
        kind: options.kind,
        pins,
        editors: options.editors,
        portless: options.portless,
      });
      if (!workspace) {
        recovery = "git init --initial-branch=main";
        await runStep(
          "Initialize Git on main",
          "git",
          ["init", "--initial-branch=main"],
          directory,
        );
      }
      recovery = "bun install";
      await runStep(
        workspace ? "Install workspace dependencies" : "Install dependencies and configure hooks",
        process.execPath,
        ["install"],
        workspace?.root ?? directory,
      );
      recovery = "bun run fmt && bun run check";
      await runStep("Format project files", process.execPath, ["--bun", "vp", "fmt"], directory);
      recovery = "bun run check";
      await runStep(
        "Check formatting, lint and types",
        process.execPath,
        ["run", "check"],
        directory,
      );
      recovery = "bun run test";
      await runStep("Run tests", process.execPath, ["run", "test"], directory);
      outro(
        `Ready: ${directory}\n${options.portless ? "Make sure Portless is installed. " : ""}Run bun run dev from the project directory.`,
      );
    } catch (error) {
      const quoted = "'" + directory.replaceAll("'", "'\\''") + "'";
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\nProject retained at ${directory}.\nRecover: cd ${quoted} && ${recovery}\nThen run bun install, bun run fmt, bun run check, and bun run test.`,
      );
    }
  },
});

export default command;

async function runStep(label: string, executable: string, args: string[], cwd: string) {
  log.step(label);
  const child = spawn(executable, args, {
    cwd,
    stdio: "inherit",
    env: process.env,
    detached: true,
  });
  let interrupted = false;
  const interrupt = () => {
    interrupted = true;
    void stopProcessGroup(child, "SIGINT");
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    const status = await new Promise<number | null>((done, reject) => {
      child.once("error", reject);
      child.once("close", done);
    });
    if (interrupted) {
      process.exitCode = 130;
      throw new Error(`${label} cancelled.`);
    }
    if (status !== 0) throw new Error(`${label} failed (exit ${status ?? "signal"}).`);
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}
