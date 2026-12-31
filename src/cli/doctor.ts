import { defineCommand, showUsage } from "citty";

import { readStackConfig } from "../config/load";
import { color, intro } from "./output";
import { dashboardSettings, inspectProject } from "./project";
import { inspectLifecycleScripts } from "./scripts";
import { workspaceDoctor } from "./workspace-doctor";

const command = defineCommand({
  meta: { description: "Explain the detected application structure" },
  args: {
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
    if (args.workspace) return workspaceDoctor(!!args.json);
    const stack = await readStackConfig();
    const project = inspectProject(
      { config: args["auth-config"], schema: args["auth-schema"] },
      stack.config,
    );
    const scripts = inspectLifecycleScripts(stack.config);
    const jobsDashboard = stack.config.jobsDashboard;
    if (args.json)
      console.log(
        JSON.stringify({ ...project, config: { source: stack.source, scripts, jobsDashboard } }),
      );
    else {
      intro("doctor");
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
        ...(project.database.dev
          ? [{ label: "Development migrations", present: true, detail: project.database.dev }]
          : []),
      ]);
      section("Authentication", [
        {
          label: "Better Auth",
          present: project.auth.enabled,
          error: !project.auth.ready,
          detail: project.auth.reason,
        },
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
      if (!project.frontend.enabled && !project.backend.enabled && !project.worker.enabled)
        console.log(
          color.red(
            "No application detected. Add src/index.html, src/server/index.ts, or src/server/worker.ts.",
          ),
        );
    }
    if (
      (!project.frontend.enabled && !project.backend.enabled && !project.worker.enabled) ||
      !project.frontend.ready ||
      scripts.some((script) => !script.ready) ||
      !project.database.ready ||
      !project.auth.ready ||
      !project.i18n.ready
    )
      process.exitCode = 1;
  },
});

function section(
  title: string,
  rows: { label: string; present: boolean; detail: string; error?: boolean }[],
) {
  console.log(`\n${color.bold(title)}`);
  for (const row of rows) {
    const mark = row.error ? color.red("!") : row.present ? color.green("✓") : color.dim("○");
    console.log(`  ${mark} ${row.label}`);
    console.log(color.dim(`    ${row.detail}`));
  }
}

export default command;
