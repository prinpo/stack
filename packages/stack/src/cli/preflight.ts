import { defineCommand, showUsage } from "citty";
import { pathToFileURL } from "node:url";

import { loadServerEnv } from "../env/server";
import { type ReadinessReport, isReadiness } from "../readiness-checks";
import { takeOptions } from "./options";
import { probeArgs, probeFile, runProbe, sendProbe } from "./probe";

if (import.meta.main && process.send) {
  await sendProbe(async (file) => {
    await loadServerEnv({ client: false });
    const module = await import(pathToFileURL(file).href);
    const readiness = module.readiness ?? module.default;
    if (!isReadiness(readiness)) throw new TypeError("Expected defineReadiness.");
    return readiness.check();
  });
}

const preflight = defineCommand({
  meta: { name: "preflight", description: "Run explicit application readiness checks" },
  args: {
    ...probeArgs,
    module: {
      type: "string",
      description: "Path to a module exporting readiness or a default definition",
    },
  },
  async run({ rawArgs }) {
    if (rawArgs.includes("--help") || rawArgs.includes("-h")) {
      await showUsage(preflight, { meta: { name: "stack" } });
      return;
    }
    const { values, rest } = takeOptions(
      rawArgs,
      ["module", "entry", "env", "timeout-ms"],
      ["json"],
    );
    if (rest.length) throw new Error("Use stack preflight --module <file> or --entry <name>.");
    let report;
    try {
      const file = probeFile(values.module, values.entry);
      report = await runProbe<ReadinessReport>(import.meta.path, file, values);
    } catch {
      report = { ok: false, error: "configuration" };
    }
    if (values.json) console.log(JSON.stringify(report));
    else if ("error" in report)
      console.error(
        `Preflight ${report.error}. Check --module or --entry, the server environment and timeout.`,
      );
    else {
      console.log(`Readiness ${report.status}`);
      for (const check of report.checks)
        console.log(
          `${check.name} (${check.critical ? "critical" : "optional"}) ${check.status} · ${check.durationMs} ms`,
        );
    }
    if (!report.ok) process.exitCode = 1;
  },
});
export default preflight;
