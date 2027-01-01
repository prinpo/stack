import { relative } from "node:path";

import { color, doctorSection, intro } from "./output";
import { type Application, type DevelopmentPort, inspectWorkspace } from "./workspace-inspection";

type WorkspaceInspection = ReturnType<typeof inspectWorkspace>;

function details(...items: (string | number | false | undefined)[]) {
  return items.filter(Boolean).join(" · ");
}

function count(n: number, noun: string) {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function applicationDetail(app: Application, ports: DevelopmentPort[]) {
  const { report, portless } = app;
  if (!report) return "Could not inspect application";
  const { frontend, backend, worker, database, auth, i18n, compose, previewCompose } = report;
  const capabilities = [
    frontend.enabled && "Frontend",
    backend.enabled && "Backend",
    worker.enabled && "Worker",
  ]
    .filter(Boolean)
    .join(" + ");
  const development = portless
    ? `Portless name: ${portless}`
    : ports.length &&
      `Dev ${ports.length === 1 ? "port" : "ports"}: ${ports.map(({ area, port }) => area + " " + port).join(", ")}`;
  const features = [
    database.enabled && `Drizzle (${count(database.count, "migration")})`,
    auth.enabled && "Better Auth",
    i18n.enabled && "General Translation",
    compose.enabled && "Dev Compose",
    previewCompose.enabled && "Preview Compose",
  ];
  return [details(capabilities || "No application entry", development), details(...features)]
    .filter(Boolean)
    .join("\n");
}

function printChecks({ report, members, problems, conflicts, ports }: WorkspaceInspection) {
  const { applications, packages, starterIssues } = report;
  const starters = Object.entries(starterIssues);
  const blocked = starters.filter(([, errors]) => errors.length).map(([kind]) => "--" + kind);
  const compatible = starters.filter(([, errors]) => !errors.length).map(([kind]) => "--" + kind);
  const memberConflicts = conflicts.filter(({ names }) => names.length);
  const portless = applications.filter((app) => app.portless).length;
  const listeners = [...ports.values()].flat().length;
  doctorSection("Workspace checks", [
    {
      label: "Workspace structure",
      present: !!members.length,
      error: !!problems.size,
      detail: members.length
        ? details(
            "Package names and links",
            applications.length && "bunfig.toml",
            portless && count(portless, "Portless name"),
            listeners && count(listeners, "development port"),
          )
        : "No workspace members found",
    },
    {
      label: "Dependency versions in existing apps and packages",
      present: !!(applications.length || packages.length),
      error: !!memberConflicts.length,
      detail: memberConflicts.length
        ? `${count(memberConflicts.length, "conflict")} with Stack’s tested versions`
        : applications.length || packages.length
          ? "No conflicts with Stack’s tested versions"
          : "No Stack members to check",
    },
    {
      label: "New apps (stack init)",
      error: !!blocked.length,
      detail: [
        compatible.length && "Compatible: " + compatible.join(", "),
        blocked.length && "Blocked: " + blocked.join(", "),
      ]
        .filter(Boolean)
        .join("\n"),
    },
  ]);
}

function conflictRow(
  { dep, range, pin, flags, names }: WorkspaceInspection["conflicts"][number],
  applications: Application[],
  starterCount: number,
) {
  const allApps = applications.length > 1 && applications.every((app) => names.includes(app.name));
  const affected = allApps
    ? [
        applications.length === 2 ? "Both apps" : `All ${applications.length} apps`,
        ...names.filter((name) => !applications.some((app) => app.name === name)),
      ]
    : names;
  const scope = details(
    affected.join(", "),
    flags.length === starterCount
      ? "All starters"
      : flags.length && "stack init " + flags.join(", "),
  );
  const found = range || "missing catalog entry";
  const label = `${dep}  found ${found} · expected ${pin}`;
  return label.length + 4 <= (process.stderr.columns || 80)
    ? { label, detail: scope, error: true }
    : { label: dep, detail: `Found ${found}\nExpected ${pin}\n${scope}`, error: true };
}

function printWorkspace(workspace: WorkspaceInspection) {
  const { report, root, members, consumers, ports, conflicts, affected, problems } = workspace;
  const { applications, packages, starterIssues, issues } = report;
  const others = members.length - applications.length - packages.length;
  const summary = details(
    problems.size && count(problems.size, "workspace issue"),
    conflicts.length && count(conflicts.length, "dependency conflict"),
  );
  intro("doctor --workspace");
  doctorSection(`Bun workspace  ${color.dim(root)}`, [
    {
      error: !!issues.length,
      label: summary || "All checks passed",
      detail: details(
        count(applications.length, "Stack app"),
        count(packages.length, "shared package"),
        others && count(others, "other member"),
      ),
    },
  ]);
  function memberRow(name: string, path: string, detail: string) {
    const versions = conflicts.filter((conflict) => conflict.names.includes(name)).length;
    const location = name === path ? "" : "  " + color.dim(path);
    return {
      label: details(color.bold(name) + location, versions && count(versions, "version conflict")),
      error: affected.has(name) || !!versions,
      detail,
    };
  }

  doctorSection(
    "Applications",
    applications.length
      ? applications.map((app) =>
          memberRow(app.name, app.path, applicationDetail(app, ports.get(app.path) ?? [])),
        )
      : [
          {
            label: "No Stack applications detected",
            present: false,
            detail:
              "Looking for members with @prinpo/stack and an app entry, stack.config.ts or stack dev script.",
          },
        ],
  );
  doctorSection(
    "Shared packages",
    packages.length
      ? packages.map((name) => {
          const member = members.find((pkg) => pkg.name === name)!;
          const names = consumers.get(name);
          return memberRow(
            name,
            relative(root, member.dir),
            names ? `Used by ${names.join(", ")}` : "No Stack app depends on this package",
          );
        })
      : [{ label: "No shared packages detected", present: false }],
  );
  printChecks(workspace);
  if (problems.size)
    doctorSection(
      "Workspace issues",
      [...problems.values()].map((problem) => ({ ...problem, error: true })),
      "stderr",
    );
  if (conflicts.length) {
    doctorSection(
      "Dependency conflicts",
      conflicts.map((conflict) =>
        conflictRow(conflict, applications, Object.keys(starterIssues).length),
      ),
      "stderr",
    );
    console.error(
      "\n  Check the Bun version, dependencies, catalog and overrides in package.json.",
    );
  }
}

export function workspaceDoctor(json: boolean) {
  const workspace = inspectWorkspace();
  if (json) console.log(JSON.stringify(workspace.report));
  else printWorkspace(workspace);
  if (workspace.report.issues.length) process.exitCode = 1;
}
