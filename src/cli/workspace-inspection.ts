import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import type { checkMigrations } from "../database/check";

import { type DoctorReport, doctorProblems } from "./doctor-report";
import {
  type AppKind,
  type DependencyIssue,
  dependencyMessage,
  memberDependencyIssues,
  ownedDependencyIssues,
  planStarter,
  workspacePolicy,
} from "./init/dependencies";
import {
  dependenciesOf,
  manifestAt,
  requirements,
  workspaceMembers,
  workspaceRoot,
} from "./workspace";

function textFile(path: string) {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

export function inspectApplication(dir: string, path: string, deep = false) {
  const result = Bun.spawnSync(
    [
      process.execPath,
      "--no-env-file",
      join(import.meta.dir, "main.ts"),
      "doctor",
      ...(deep ? ["--deep"] : []),
      "--json",
    ],
    { cwd: dir, timeout: deep ? 120_000 : undefined },
  );
  let report:
    | (DoctorReport & {
        dependencyIssues: string[];
        database: { schemaCheck?: Awaited<ReturnType<typeof checkMigrations>> };
      })
    | undefined;
  try {
    if (result.stdout.length) {
      const parsed = JSON.parse(result.stdout.toString().trim().split("\n").at(-1)!);
      if (parsed?.frontend && Array.isArray(parsed?.config?.scripts)) report = parsed;
    }
  } catch {
    return { error: result.stderr.toString().trim() || `could not read doctor output in ${path}` };
  }
  if (!result.success || !report)
    return {
      report,
      error:
        result.stderr.toString().trim() ||
        `application checks failed (run stack doctor in ${path})`,
    };
  return { report };
}

export interface DevelopmentPort {
  area: string;
  port: string;
  strict: boolean;
}

function developmentPorts(dir: string, dev: string, report?: DoctorReport) {
  const ports: DevelopmentPort[] = [];
  if (!/\bstack dev\b/.test(dev)) return ports;
  if (report?.frontend?.enabled) {
    const server = textFile(join(dir, "vite.config.ts")).match(/server\s*:\s*\{([^}]*)/)?.[1] ?? "";
    ports.push({
      area: "frontend",
      port: server.match(/\bport\s*:\s*(\d+)/)?.[1] ?? "5173",
      strict: /\bstrictPort\s*:\s*true\b/.test(server),
    });
  }
  if (report?.backend?.enabled) {
    const env = [".env", ".env.local", ".env.development", ".env.development.local"]
      .map((file) => textFile(join(dir, "env/server", file)))
      .join("\n");
    ports.push({
      area: "backend",
      strict: false,
      port:
        dev.match(/\bPORT=(\d+)/)?.[1] ??
        [...env.matchAll(/^PORT=(\d+)\s*$/gm)].at(-1)?.[1] ??
        "3000",
    });
  }
  return ports;
}

export interface Application {
  name: string;
  path: string;
  portless?: string;
  dependencyIssues: string[];
  report?: DoctorReport;
}

export function inspectWorkspace() {
  const workspace = workspaceRoot();
  if (!workspace) throw new Error("Run stack doctor --workspace in a Bun workspace.");
  const members = workspaceMembers(workspace);
  const applications: Application[] = [];
  const packages = new Set<string>();
  const consumers = new Map<string, string[]>();
  const ports = new Map<string, DevelopmentPort[]>();
  const issues = new Set<string>();
  const problems = new Map<string, { label: string; detail?: string }>();
  const affected = new Set<string>();
  const problem = (message: string, names: string[], label = message, detail?: string) => {
    issues.add(message);
    problems.set(message, { label, detail });
    for (const name of names) affected.add(name);
  };

  // Keep the per-member JSON messages while grouping equal conflicts for the terminal.
  const policy = workspacePolicy(workspace);
  const conflicts = new Map<string, DependencyIssue & { flags: string[]; names: string[] }>();
  function conflict(issue: DependencyIssue) {
    const group = conflicts.get(issue.message) ?? { ...issue, flags: [], names: [] };
    conflicts.set(issue.message, group);
    return group;
  }
  function checkStarter(kind: AppKind) {
    return planStarter(kind, policy).issues.map((issue) => {
      conflict(issue).flags.push("--" + kind);
      return issue.message;
    });
  }
  const starterIssues = {
    frontend: checkStarter("frontend"),
    backend: checkStarter("backend"),
    fullstack: checkStarter("fullstack"),
  };
  for (const { flags, message } of conflicts.values())
    issues.add(`init ${flags.join(", ")}: ${message}`);

  const claims = new Map<string, { name: string; label: string }>();
  const claim = (key: string, name: string, label = name) => {
    const previous = claims.get(key);
    if (previous && previous.label !== label)
      problem(`Duplicate ${key}: ${previous.label}, ${label}`, [previous.name, name]);
    claims.set(key, { name, label });
  };

  function checkDependencies(name: string, findings: DependencyIssue[]) {
    return findings.map((issue) => {
      conflict(issue).names.push(name);
      const message = dependencyMessage(issue);
      issues.add(`${name}: ${message}`);
      return message;
    });
  }

  // Check the root and linked packages for independent declarations. The root
  // overrides themselves are already checked for starters and Stack members.
  const declarations = { ...policy, overrides: undefined };
  checkDependencies(
    "workspace root",
    ownedDependencyIssues(manifestAt(workspace.root), declarations),
  );
  const checked = new Set<string>();
  for (const member of members) {
    const { dir, name, manifest } = member;
    const path = relative(workspace.root, dir);
    claim("workspace package " + name, name, path);
    if (!requirements(manifest)["@prinpo/stack"]) continue;
    const dependencyIssues = checkDependencies(name, memberDependencyIssues(manifest, policy));
    const shared = dependenciesOf(member, members);
    for (const pkg of shared) {
      if (checked.has(pkg.dir) || requirements(pkg.manifest)["@prinpo/stack"]) continue;
      checked.add(pkg.dir);
      checkDependencies(pkg.name, ownedDependencyIssues(pkg.manifest, declarations));
    }
    for (const dep of shared) packages.add(dep.name);
    for (const pkg of [member, ...shared])
      for (const [key, value] of Object.entries(requirements(pkg.manifest)))
        if (value.startsWith("workspace:") && !members.some((m) => m.name === key))
          problem(`${pkg.name}: missing workspace dependency ${key}`, [pkg.name]);
    const dev = manifest.scripts?.dev ?? "";
    if (
      ![
        "src/index.html",
        "src/server/index.ts",
        "src/server/worker.ts",
        "stack.config.ts",
        "index.html",
      ].some((file) => existsSync(join(dir, file))) &&
      !/\bstack dev\b/.test(dev)
    ) {
      packages.add(name);
      continue;
    }
    for (const dep of shared) {
      const names = consumers.get(dep.name) ?? [];
      names.push(name);
      consumers.set(dep.name, names);
    }
    const { report, error } = inspectApplication(dir, path);
    if (error) {
      const reasons = report && doctorProblems(report);
      // Doctor also fails on direct declarations, already grouped above.
      if (reasons?.length || !report?.dependencyIssues?.length)
        problem(`${name}: ${error}`, [name], path, reasons?.length ? reasons.join("\n") : error);
    }
    try {
      if ((Bun.TOML.parse(textFile(join(dir, "bunfig.toml"))) as { env?: boolean }).env !== false)
        problem(`${name}: set env = false in bunfig.toml`, [name]);
    } catch {
      problem(`${name}: invalid bunfig.toml`, [name]);
    }
    const portless = dev.match(/\bportless\s+(?:--name\s+)?([\w.-]+)/)?.[1];
    if (portless) claim("Portless name " + portless.toLowerCase(), name);
    else {
      const listeners = developmentPorts(dir, dev, report);
      ports.set(path, listeners);
      for (const { area, port, strict } of listeners)
        if (strict) claim("port " + port, name, name + " " + area);
    }
    applications.push({ name, path, portless, dependencyIssues, report });
  }
  const libraries = [...packages]
    .filter((name) => !applications.some((app) => app.name === name))
    .sort();
  return {
    report: { applications, packages: libraries, starterIssues, issues: [...issues] },
    root: workspace.root,
    members,
    consumers,
    ports,
    conflicts: [...conflicts.values()],
    affected,
    problems,
  };
}
