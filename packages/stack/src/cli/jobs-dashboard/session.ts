import { dashboardRegistry, defaultDashboardPort } from "../jobs";
import { startDashboard } from "./server";

// Preview uses production runtime settings even for a local development profile.
try {
  const profile = process.env.APP_ENV;
  if (!profile || !/^[\w.-]+$/.test(profile)) throw new Error("Invalid dashboard profile name.");
  await startDashboard({
    profile,
    mode: process.env.NODE_ENV ?? "development",
    port: defaultDashboardPort,
    path: dashboardRegistry(),
    remote: false,
    actions: process.argv.includes("--actions"),
    payloads: process.argv.includes("--payloads"),
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
