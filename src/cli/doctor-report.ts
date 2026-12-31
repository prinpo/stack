import type { inspectProject } from "./project";
import type { inspectLifecycleScripts } from "./scripts";

export type DoctorReport = ReturnType<typeof inspectProject> & {
  config: { scripts: ReturnType<typeof inspectLifecycleScripts> };
};

export const noApplication =
  "No application detected. Add src/index.html, src/server/index.ts, or src/server/worker.ts.";

export function doctorProblems(report: DoctorReport) {
  const { frontend, backend, worker, database, auth, i18n, config } = report;
  const problems = [];
  if (!frontend.enabled && !backend.enabled && !worker.enabled) problems.push(noApplication);
  for (const check of [frontend, database, auth, i18n])
    if (!check.ready) problems.push(check.reason);
  for (const script of config.scripts)
    if (!script.ready) problems.push(`${script.name} is missing from package.json scripts`);
  return problems;
}
