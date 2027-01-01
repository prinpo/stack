import { defineCommand, showUsage } from "citty";

import { authMigrationAdvice } from "../auth/files";
import { readStackConfig } from "../config/load";
import { checkMigrations } from "../database/check";
import { directDependencyIssues } from "./dependency-issues";
import { doctorProblems, noApplication } from "./doctor-report";
import { environment } from "./options";
import { color, intro, doctorSection as section } from "./output";
import { dashboardSettings, inspectProject } from "./project";
import { inspectLifecycleScripts } from "./scripts";
import { workspaceDoctor } from "./workspace-doctor";

const command = defineCommand({
  meta: { description: "Explain the detected application structure" },
  args: {
    deep: {
      type: "boolean",
      description: "Check generated auth schema and managed SQL snapshots offline",
    },
    json: { type: "boolean", description: "Output JSON for agents" },
    workspace: {
      type: "boolean",
      description: "Check Stack applications and starter dependencies in the Bun workspace",
    },
    "auth-config": { type: "string", description: "Custom auth config path" },
    "auth-schema": { type: "string", description: "Custom generated auth schema path" },
  },
  async run({ args, rawArgs }) {
    if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
      await showUsage(command, { meta: { name: "stack" } });
      return;
    }
    if (args.workspace && args.deep)
      throw new Error("Run stack doctor --deep in each application directory.");
    if (args.workspace) return workspaceDoctor(!!args.json);
    const stack = await readStackConfig();
    const project = inspectProject(
      { config: args["auth-config"], schema: args["auth-schema"] },
      stack.config,
    );
    const { auth, database } = project;
    if (args.deep && auth.enabled && auth.schemaPresent) {
      const { authFreshness } = await import("./auth");
      auth.freshness = await authFreshness(auth.config, auth.schema);
      auth.ready = auth.freshness === "current";
      auth.reason = auth.ready
        ? "Generated auth schema is current."
        : auth.freshness === "stale"
          ? `Generated auth schema is out of date. Run stack auth generate --yes. ${authMigrationAdvice(database.enabled)}`
          : "Could not verify generated auth schema. Run stack auth check for details.";
    }
    const schemaCheck =
      args.deep && database.enabled ? await checkMigrations(environment()) : undefined;
    if (schemaCheck && !schemaCheck.ready) {
      database.ready = false;
      database.reason = schemaCheck.reason;
    }
    const scripts = inspectLifecycleScripts(stack.config);
    const jobsDashboard = stack.config.jobsDashboard;
    const dependencyIssues = directDependencyIssues();
    const report = {
      dependencyIssues,
      ...project,
      database: { ...database, schemaCheck },
      config: { source: stack.source, scripts, jobsDashboard },
    };
    const problems = [...doctorProblems(report), ...dependencyIssues];
    if (args.json) console.log(JSON.stringify(report));
    else {
      intro("doctor");
      if (dependencyIssues.length)
        section(
          "Stack dependencies",
          dependencyIssues.map((label) => ({ label, present: false, error: true })),
        );
      section("Stack configuration", [
        { label: "Source", present: stack.source !== "defaults", detail: stack.source },
        ...(["dev", "preview"] as const).flatMap((mode) => {
          const settings = dashboardSettings(stack.config, mode);
          if (!settings) return [];
          return [
            {
              label: `${mode} jobs dashboard`,
              present: true,
              detail: `Local Redis only · ${settings.actions ? "Actions enabled" : "Read only"} · Payloads ${settings.payloads ? "visible (sensitive)" : "hidden"}`,
            },
          ];
        }),
        ...scripts.map(({ command, phase, name, ready }) => ({
          label: `${command} ${phase}`,
          present: ready,
          error: !ready,
          detail: ready ? name : `${name} is missing from package.json scripts`,
        })),
      ]);
      section("Application capabilities", [
        {
          label: "Frontend",
          present: project.frontend.enabled,
          error: !project.frontend.ready,
          detail: project.frontend.reason,
        },
        { label: "Worker", present: project.worker.enabled, detail: project.worker.reason },
        { label: "Backend", present: project.backend.enabled, detail: project.backend.reason },
      ]);
      section(
        "Environment schemas",
        (["client", "server"] as const).map((area) => ({
          label: area === "client" ? "Client" : "Server",
          present: project.env[area],
          detail: `env/${area}${project.env[area] ? "" : " not found; defaults apply"}`,
        })),
      );
      section("Local dependencies", [
        {
          label: "Development Compose",
          present: project.compose.enabled,
          detail: project.compose.reason,
        },
        {
          label: "Preview Compose",
          present: project.previewCompose.enabled,
          detail: project.previewCompose.reason,
        },
      ]);
      section("Database", [
        {
          label: "Drizzle",
          present: project.database.enabled,
          error: !project.database.ready,
          detail:
            project.database.enabled && project.database.ready
              ? `${project.database.reason} in ${project.database.directory}/`
              : project.database.reason,
        },
        {
          label: "Ownership",
          present: database.configured || database.ownership === "external",
          detail: database.ownership,
        },
        {
          label: "Development migrations",
          present: database.dev === "migrate",
          detail: database.dev,
        },
        ...(schemaCheck?.ready ? [{ label: "SQL schema", detail: schemaCheck.reason }] : []),
      ]);
      section("Authentication", [
        {
          label: "Better Auth",
          present: project.auth.enabled,
          error: !project.auth.ready,
          detail: project.auth.reason,
        },
        ...(auth.enabled
          ? [
              {
                label: "Generated schema",
                present: auth.schemaPresent,
                error: !auth.ready,
                detail: `${auth.schemaPresent ? "Present" : "Missing"} · Freshness ${auth.freshness.replace("_", " ")}`,
              },
            ]
          : []),
      ]);
      section("Internationalization", [
        {
          label: "General Translation",
          present: project.i18n.enabled,
          error: !project.i18n.ready,
          detail: project.i18n.defaultLocale
            ? project.i18n.locales
                .map((locale) =>
                  locale === project.i18n.defaultLocale ? `${locale} (default)` : locale,
                )
                .join(", ")
            : project.i18n.reason,
        },
      ]);
      if (problems.includes(noApplication)) console.log(color.red(noApplication));
    }
    if (problems.length) process.exitCode = 1;
  },
});

export default command;
