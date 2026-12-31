import {
  defineReadiness,
  liveness,
  readinessPlugin,
  readinessResponse,
} from "@prinpo/stack/readiness";
import { Elysia } from "@prinpo/stack/server";
import { spawnSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test, vi } from "vite-plus/test";

import { createTestDirectory } from "./test-utils/directory";

test("liveness stays independent, optional failures degrade and critical failures stop traffic", async () => {
  const critical = vi.fn(() => true);
  const optional = vi.fn(async () => {
    throw new Error("private-token", { cause: "private-url" });
  });
  const readiness = defineReadiness({ critical: { db: critical }, optional: { mail: optional } });
  const app = new Elysia().use(readinessPlugin(readiness));
  const get = (path: string) => app.handle(new Request("http://localhost" + path));
  const live = await get("/live");
  expect(live.status).toBe(200);
  expect(await live.json()).toEqual(await liveness().json());
  expect(critical).not.toHaveBeenCalled();
  expect(optional).not.toHaveBeenCalled();
  const ready = await get("/ready");
  expect(ready.headers.get("cache-control")).toBe("no-store");
  expect(ready.status).toBe(200);
  expect(await ready.json()).toEqual({ ok: true, status: "degraded" });
  critical.mockReturnValue(false);
  const failed = await get("/ready");
  expect(failed.status).toBe(503);
  expect(await failed.json()).toEqual({ ok: false, status: "unavailable" });
  const details = await readinessResponse(readiness, { details: true });
  expect(details.status).toBe(503);
  const body = await details.text();
  expect(body).not.toContain("private-");
  expect(JSON.parse(body)).toMatchObject({
    ok: false,
    checks: [
      { name: "db", critical: true, status: "failed" },
      { name: "mail", critical: false, status: "failed" },
    ],
  });
});

test("checks run concurrently, share unfinished work and abort at independent deadlines", async () => {
  const hung = Promise.withResolvers<void>();
  const check = vi.fn((_signal: AbortSignal) => hung.promise);
  const other = vi.fn(() => true);
  const readiness = defineReadiness({
    critical: { cache: { check, timeoutMs: 20 }, db: other },
  });
  const first = readiness.check();
  const second = readiness.check();
  await Promise.resolve();
  expect(other).toHaveBeenCalledTimes(1);
  const report = await first;
  expect(report).toMatchObject({
    ok: false,
    checks: [{ status: "timeout" }, { status: "passed" }],
  });
  expect(await second).toEqual(report);
  expect(check.mock.calls[0][0].aborted).toBe(true);
  expect((await readiness.check()).ok).toBe(false);
  expect(check).toHaveBeenCalledTimes(1);
  hung.resolve();
  await expect.poll(async () => (await readiness.check()).status).toBe("ready");
});

test("late synchronous successes cannot override a deadline", async () => {
  const readiness = defineReadiness({
    critical: {
      blocked: () => {
        Bun.sleepSync(15);
        return true;
      },
    },
    timeoutMs: 5,
  });
  expect(await readiness.check()).toMatchObject({ ok: false, checks: [{ status: "timeout" }] });
});

test("readiness rejects ambiguous names, empty definitions and invalid deadlines", () => {
  const checks = { db: () => true };
  expect(() => defineReadiness({})).toThrow();
  expect(() => defineReadiness({ critical: checks, optional: checks })).toThrow();
  expect(() => defineReadiness({ critical: { "redis://secrets": () => true } })).toThrow();
  expect(() => defineReadiness({ critical: checks, timeoutMs: 0 })).toThrow();
  expect(() =>
    defineReadiness({ critical: { db: { check: () => true, timeoutMs: Infinity } } }),
  ).toThrow();
});

test("preflight loads only explicit source or manifest entries, isolates output and bounds imports", async () => {
  const cwd = await createTestDirectory("preflight");
  const run = (...args: string[]) => {
    const result = spawnSync(
      "bun",
      ["--no-env-file", resolve("src/cli/main.ts"), "preflight", "--json", ...args],
      {
        cwd,
        encoding: "utf8",
        timeout: 5000,
        env: { ...process.env, VARLOCK_TELEMETRY_DISABLED: "1" },
      },
    );
    expect(result.stderr).toBe("");
    expect(result.stdout).not.toContain("private-");
    return { exit: result.status, ...JSON.parse(result.stdout) };
  };
  try {
    await mkdir(join(cwd, "dist/server/src"), { recursive: true });
    await writeFile(
      join(cwd, "dist/manifest.json"),
      JSON.stringify({
        version: 3,
        backend: true,
        frontend: false,
        worker: false,
        database: false,
        config: { standalone: { entries: { check: "src/preflight.ts" } } },
      }),
    );
    await writeFile(
      join(cwd, "dist/server/src/preflight.ts"),
      `
      import {defineReadiness} from "@prinpo/stack/readiness";
      console.log("private-data");
      setInterval(()=>{},10000);
      export default defineReadiness({
        critical: {profile:()=>process.env.APP_ENV==="staging" && process.env.NODE_ENV==="production" && process.env._STACK_DATABASE_BUILT==="1"},
        optional: {remote:()=>{throw new Error("private-secret")}}
      });
    `,
    );
    await writeFile(
      join(cwd, "source.ts"),
      `
      import {defineReadiness} from "@prinpo/stack/readiness";
      export const readiness=defineReadiness({
        critical:{db:()=>{throw Error("private-url")}}
      });
    `,
    );
    expect(run("--module", "source.ts")).toMatchObject({
      exit: 1,
      ok: false,
      status: "unavailable",
      checks: [{ name: "db", status: "failed" }],
    });
    expect(run("--entry", "check", "--env", "staging")).toMatchObject({
      exit: 0,
      ok: true,
      status: "degraded",
    });
    expect(run()).toMatchObject({ exit: 1, ok: false, error: "configuration" });
    expect(run("--entry", "missing")).toMatchObject({ exit: 1, ok: false, error: "configuration" });
    await writeFile(join(cwd, "bad.ts"), 'export default {check:()=>({secret:"private-key"})}');
    expect(run("--module", "bad.ts")).toMatchObject({ exit: 1, error: "unavailable" });
    await writeFile(join(cwd, "stuck.ts"), "await Bun.sleep(20000)");
    expect(run("--module", "stuck.ts", "--timeout-ms", "200")).toMatchObject({
      exit: 1,
      error: "timeout",
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}, 15000);
