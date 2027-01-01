import type { StandardSchemaV1 } from "@prinpo/stack/forms";
import type { DrainContext } from "@prinpo/stack/logger";

import { logger } from "@prinpo/stack/logger/elysia";
import { Elysia, t } from "@prinpo/stack/server";
import { spawnSync } from "node:child_process";
import { expect, test, vi } from "vite-plus/test";

// Elysia reads NODE_ENV when the module loads. Check actual console output as
// well as the separate request metadata handed to sampling, enrich and drain.
test.each([true, false])("production validation logs omit submitted data (aot %s)", (aot) => {
  const run = spawnSync(
    "bun",
    [
      "--no-env-file",
      new URL("./logger-validation.fixture.ts", import.meta.url).pathname,
      String(aot),
    ],
    { encoding: "utf8", env: { ...process.env, NODE_ENV: "production" } },
  );
  expect(run.status, run.stderr).toBe(0);
  expect(run.stderr + run.stdout).not.toContain("PRIVATE");
  const lines = (run.stdout + "\n" + run.stderr)
    .trim()
    .split(/\n+/)
    .map((line) => JSON.parse(line));
  const events = lines.filter((line) => !line.stage);
  const statuses = lines.filter((line) => line.stage === "status").map((line) => line.value);
  const drains = lines.filter((line) => line.stage === "drain").map((line) => line.value);
  const cases = [
    ["body", "body", [["items", 0, "a~/b"]]],
    ["query", "query", [["search"]]],
    ["params", "params", [["id"]]],
    ["headers", "headers", [["x-probe"]]],
    ["multipart", "body", [["upload"]]],
    ["forms", "body", [["name"]]],
    ["form-query", "query", [["search"]]],
    ["form-params", "params", [["id"]]],
    ["form-crash", "body", [], 500],
    ["record", "body", []],
    ["nested", "body", [["passphrase"]], 500],
    ["api", "body", [["passphrase"]], 409],
    ["decode", "unknown", [], 500, "UNKNOWN"],
    ["standard", "unknown", [], 500, "UNKNOWN"],
    ["parse", "body", [], aot ? 400 : 500, "PARSE"],
  ] as const;
  expect(events).toHaveLength(cases.length + 1);
  expect(drains).toHaveLength(events.length);
  for (const stage of ["start", "keep", "enrich", "finish"]) {
    expect(lines.filter((line) => line.stage === stage)).toHaveLength(events.length);
  }
  for (const [route, source, fields, status = 422, code] of cases) {
    expect(statuses).toContainEqual({ path: route, status });
    const path = route === "parse" && !aot ? "/" : "/" + route + "/:id";
    const event = events.find((event) => event.path === path);
    expect(event).toMatchObject({
      status,
      error: {
        code: code ?? (route.startsWith("form") ? "INVALID_FORM" : "VALIDATION"),
        status: route === "api" || route === "nested" ? 422 : status,
        data: { source, fields },
      },
    });
    expect(event.error).not.toHaveProperty("stack");
    expect(event.error).not.toHaveProperty("cause");
    expect(drains).toContainEqual({ event, request: expect.objectContaining({ path }) });
  }
  expect(drains).toContainEqual(
    expect.objectContaining({
      event: expect.objectContaining({
        path: "/ordinary/normal",
        requestId: "normal-id",
        error: expect.objectContaining({
          cause: expect.objectContaining({ message: "ordinary diagnostic" }),
        }),
      }),
      headers: expect.objectContaining({ "x-probe": "normal" }),
    }),
  );
});

test.each([
  ["development", "development", undefined, false],
  ["development", "development", true, true],
  ["production", "development", true, false],
  ["development", "production", true, false],
  ["test", "test", true, false],
] as const)(
  "raw diagnostics require explicit development opt-in (%s, %s, %s)",
  async (mode, environment, rawValidationErrors, raw) => {
    vi.stubEnv("NODE_ENV", mode);
    try {
      const events: DrainContext[] = [];
      const app = new Elysia()
        .use(
          logger({
            silent: true,
            persistence: false,
            environment,
            rawValidationErrors,
            drain(ctx) {
              events.push(ctx);
            },
          }),
        )
        .post("/input/:id", () => 1, {
          body: t.Object({ label: t.String({ minLength: 20, error: "PRIVATE custom message" }) }),
        });
      const response = await app.handle(
        new Request("http://localhost/input/PRIVATE", {
          method: "POST",
          body: JSON.stringify({ label: "PRIVATE" }),
          headers: { "content-type": "application/json" },
        }),
      );
      expect(response.status).toBe(422);
      expect(await response.text()).toContain("PRIVATE custom message");
      await vi.waitFor(() => expect(events).toHaveLength(1));
      expect(JSON.stringify(events).includes("PRIVATE")).toBe(raw);
      expect(JSON.stringify(events[0]?.event.error).includes("PRIVATE custom message")).toBe(raw);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

test("native Standard Schema diagnostics never trust issue paths or invoke the validator again", async () => {
  const events: DrainContext[] = [];
  const validate = vi.fn(async () => ({ issues: [{ path: ["PRIVATE"], message: "PRIVATE" }] }));
  const body: StandardSchemaV1 = { "~standard": { version: 1, vendor: "fixture", validate } };
  const app = new Elysia()
    .use(
      logger({
        silent: true,
        persistence: false,
        drain(ctx) {
          events.push(ctx);
        },
      }),
    )
    .post("/custom", () => 1, {
      body,
    });
  const result = await app.handle(
    new Request("http://localhost/custom", {
      method: "POST",
      body: "PRIVATE",
    }),
  );
  expect(result.status).toBe(422);
  await vi.waitFor(() => expect(events).toHaveLength(1));
  expect(validate).toHaveBeenCalledTimes(1);
  expect(events[0]?.event.error).toMatchObject({
    code: "VALIDATION",
    data: { source: "body", fields: [] },
  });
  expect(JSON.stringify(events)).not.toContain("PRIVATE");
});

test("Elysia's file signature failure retains its native 422 and service routing", async () => {
  const events: DrainContext[] = [];
  const app = new Elysia({ aot: true })
    .use(
      logger({
        silent: true,
        persistence: false,
        include: ["/upload/PRIVATE"],
        routes: { "/upload/PRIVATE": { service: "uploads" } },
        drain(ctx) {
          events.push(ctx);
        },
      }),
    )
    .post("/upload/:id", () => 1, { body: t.Object({ file: t.File({ type: "image/png" }) }) });
  const body = new FormData();
  body.set("file", new File(["PRIVATE content"], "PRIVATE.png", { type: "image/png" }));
  const result = await app.handle(
    new Request("http://localhost/upload/PRIVATE", { method: "POST", body }),
  );
  expect(result.status).toBe(422);
  expect(await result.json()).toMatchObject({ type: "validation", on: "body" });
  await vi.waitFor(() => expect(events).toHaveLength(1));
  expect(events[0]?.event).toMatchObject({
    status: 422,
    service: "uploads",
    path: "/upload/:id",
    error: { code: "INVALID_FILE_TYPE", data: { source: "body" } },
  });
  expect(JSON.stringify(events)).not.toContain("PRIVATE");
});

test("an application failure called VALIDATION retains ordinary diagnostics and its HTTP contract", async () => {
  const events: DrainContext[] = [];
  const app = new Elysia()
    .use(
      logger({
        silent: true,
        persistence: false,
        drain(ctx) {
          events.push(ctx);
        },
      }),
    )
    .get("/ordinary/:id", ({ apiError }) =>
      apiError(422, {
        code: "VALIDATION",
        message: "Business rule",
        internal: { reason: "unrelated" },
      }),
    );
  const response = await app.handle(new Request("http://localhost/ordinary/123"));
  expect(await response.json()).toEqual({
    status: 422,
    message: "Business rule",
    data: { code: "VALIDATION" },
  });
  await vi.waitFor(() => expect(events).toHaveLength(1));
  expect(events[0]?.event).toMatchObject({
    path: "/ordinary/123",
    status: 422,
    error: { message: "Business rule", internal: { reason: "unrelated" } },
  });
});
