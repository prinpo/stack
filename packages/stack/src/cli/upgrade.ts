import { defineCommand, showUsage } from "citty";
import { existsSync } from "node:fs";

import { dependencies, engines, version } from "../../package.json";
import { buildManifestPath, readBuildManifest } from "../build-manifest";
import { applicationDependencies } from "./dependency-issues";
import { noApplication } from "./doctor-report";
import { dependencyMessage, memberDependencyIssues } from "./init/dependencies";
import toolchain from "./init/toolchain.json";
import { takeOptions } from "./options";
import { doctorSection, intro } from "./output";
import { type Finding, inspectSource } from "./upgrade-source";
import { requirements } from "./workspace";
import { inspectApplication } from "./workspace-inspection";

function checkUpgrade() {
  const issues: Finding[] = [];
  const review: Finding[] = [];
  const { manifest, policy } = applicationDependencies();
  const deps = requirements(manifest);
  if (!Bun.semver.satisfies(Bun.version, engines.bun))
    issues.push({
      area: "Toolchain",
      message: `Stack ${version} requires Bun ${engines.bun}. Install Bun ${toolchain.bun}.`,
    });
  if (policy.bunIssue)
    issues.push({ area: "Toolchain", file: "package.json", message: policy.bunIssue.message });
  if (!deps["@prinpo/stack"])
    issues.push({
      area: "Dependencies",
      file: "package.json",
      message: `Declare @prinpo/stack ${version} in the application dependencies.`,
    });
  else if (!manifest.dependencies?.["@prinpo/stack"])
    review.push({
      area: "Deployment",
      file: "package.json",
      message: "Move @prinpo/stack to dependencies for standalone deployment.",
    });
  for (const issue of memberDependencyIssues(manifest, policy))
    issues.push({
      area: Object.hasOwn(dependencies, issue.dep) ? "Dependencies" : "Toolchain",
      file: "package.json",
      message: `${dependencyMessage(issue)}. Align the declaration, catalog or root override.`,
    });
  if (deps["vite-plus"] || deps.vite) {
    if (!deps.vite)
      issues.push({
        area: "Toolchain",
        file: "package.json",
        message: `Declare vite as ${toolchain.vite} alongside vite-plus ${toolchain["vite-plus"]}.`,
      });
    if (!policy.overrides?.vite)
      issues.push({
        area: "Toolchain",
        file: "package.json",
        message: `Set overrides.vite to ${toolchain.vite} at the install root.`,
      });
  }
  if (
    Object.values(manifest.scripts ?? {}).some((script) =>
      /--configLoader[= ]+runner\b/.test(script),
    )
  )
    review.push({
      area: "Toolchain",
      file: "package.json",
      message:
        "Remove --configLoader runner from Vite scripts and check the default config bundler.",
    });

  inspectSource(manifest, issues, review);
  if (existsSync("auth.dev.ts"))
    review.push({
      area: "Development login",
      file: "auth.dev.ts",
      message:
        "With mounted Auth helpers, stack dev enables /api/__stack/login on development and test profiles. Use disposable storage and a separate secret, or rename an unrelated file.",
    });
  if (existsSync(buildManifestPath)) {
    try {
      readBuildManifest();
    } catch {
      issues.push({
        area: "Deployment",
        file: buildManifestPath,
        message: "Discard the incompatible build and run stack build with this release.",
      });
    }
  }

  // Never replay application stdout, stderr or arbitrary config in the upgrade report.
  const { report, error } = inspectApplication(process.cwd(), ".", true);
  if (report) {
    if (!report.frontend.enabled && !report.backend.enabled && !report.worker.enabled)
      issues.push({ area: "Doctor", message: noApplication });
    if (!report.frontend.ready) issues.push({ area: "Frontend", message: report.frontend.reason });
    if (!report.database.ready)
      issues.push({ area: "Migrations", message: report.database.reason });
    if (!report.auth.ready) issues.push({ area: "Auth", message: report.auth.reason });
    if (!report.i18n.ready)
      issues.push({
        area: "Translations",
        file: "gt.config.json",
        message: "Check locale settings with stack doctor.",
      });
    if (report.config.scripts.some((script) => !script.ready))
      issues.push({
        area: "Doctor",
        message: "Restore missing lifecycle scripts in package.json. Run stack doctor for details.",
      });
    if (report.database.enabled) {
      review.push({
        area: "Migrations",
        message:
          report.database.dev === "manual"
            ? "Development migrations are manual. Review SQL before managed preview and production startup."
            : 'Before stack dev, review the target and pending SQL, including uncommitted migrations. Migrations run before dev.pre. Remove redundant migrate steps or set database.dev to "manual".',
      });
    } else if (report.database.ownership === "external")
      review.push({
        area: "Migrations",
        message:
          "Keep external migration ownership. Verify applied history and pending SQL with the database owner before deploying.",
      });
    if (report.frontend.enabled)
      review.push({
        area: "Blocks",
        message:
          "Review Forms for typed validation and move browser imports of server code to shared modules or import type.",
      });
    if (report.backend.enabled)
      review.push({
        area: "Blocks",
        message:
          "Review the Email and Readiness Blocks for delivery and service checks. Production keeps a fixed port.",
      });
    if (report.i18n.enabled)
      review.push({
        area: "Translations",
        message:
          "Pause inline translation uploads until you review the GT 12 migration. Back up the catalogs and keep gt-lock.json.",
      });
    if (report.worker.enabled)
      review.push({
        area: "Blocks",
        message:
          "Review Jobs schedules and queue health. Check stack worker --check in a relocated test deployment.",
      });
  }
  if (!report || (error && !issues.length))
    issues.push({
      area: "Doctor",
      message:
        "Could not complete the checks. Run stack doctor --deep --json to inspect the application, Auth schema and SQL.",
    });
  review.push({
    area: "Deployment",
    message:
      "Rebuild with this release. Declare runtime entries, private assets and dynamic dependencies in standalone. Run stack build --standalone and stack verify --standalone before testing a relocated copy with disposable services.",
  });
  return {
    ok: !issues.length,
    stack: version,
    bun: Bun.version,
    toolchain,
    auth: report?.auth.freshness,
    database: report && {
      ownership: report.database.ownership,
      dev: report.database.dev,
      migrations: report.database.count,
      sql: report.database.schemaCheck?.status,
    },
    issues,
    review,
  };
}

function row({ area, file, message }: Finding) {
  return { label: file ? `${area} · ${file}` : area, detail: message };
}

const command = defineCommand({
  meta: {
    name: "upgrade",
    description:
      "Check an application against the installed Stack release without applying changes",
  },
  args: {
    check: { type: "boolean", description: "Run the read-only upgrade checks" },
    json: { type: "boolean", description: "Output JSON for agents" },
  },
  async run({ rawArgs }) {
    if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
      await showUsage(command, { meta: { name: "stack" } });
      return;
    }
    const { values, rest } = takeOptions(rawArgs, [], ["check", "json"]);
    if (!values.check || rest.length) throw new Error("Usage: stack upgrade --check [--json]");
    const report = checkUpgrade();
    if (values.json) console.log(JSON.stringify(report));
    else {
      intro("upgrade --check");
      doctorSection("Upgrade checks", [
        ...(report.ok ? [{ label: "No blocking issues found" }] : []),
        ...(report.auth === "current" ? [{ label: "Generated Auth schema is current" }] : []),
        ...(report.database?.sql === "no_changes"
          ? [{ label: "SQL schema matches local migration snapshots" }]
          : []),
        ...report.issues.map((issue) => ({ ...row(issue), error: true })),
      ]);
      doctorSection(
        "Review before rollout",
        report.review.map((item) => ({ ...row(item), present: false })),
      );
    }
    if (!report.ok) process.exitCode = 1;
  },
});
export default command;
