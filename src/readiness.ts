import { Elysia } from "elysia";

import type { Readiness } from "./readiness-checks";

export {
  defineReadiness,
  type Readiness,
  type ReadinessCheck,
  type ReadinessOptions,
  type ReadinessReport,
} from "./readiness-checks";

const headers = { "cache-control": "no-store" };

export function liveness() {
  return Response.json({ ok: true, status: "live" }, { headers });
}

export async function readinessResponse(readiness: Readiness, options: { details?: boolean } = {}) {
  const report = await readiness.check();
  return Response.json(options.details ? report : { ok: report.ok, status: report.status }, {
    status: report.ok ? 200 : 503,
    headers,
  });
}

export function readinessPlugin(readiness: Readiness, options: { details?: boolean } = {}) {
  return new Elysia({ name: "prinpo:readiness" })
    .get("/live", () => liveness())
    .get("/ready", () => readinessResponse(readiness, options));
}
