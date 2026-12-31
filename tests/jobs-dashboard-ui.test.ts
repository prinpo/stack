// @vitest-environment happy-dom
import { readFile } from "node:fs/promises";
import { expect, test, vi } from "vite-plus/test";

test("the jobs dashboard compares attempts made to the limit and reports starts separately", async () => {
  const shell = await readFile("src/cli/jobs-dashboard/index.html", "utf8");
  document.body.innerHTML = shell.split("<body>")[1].split("</body>")[0];
  const snapshot = {
    profile: "development",
    transport: "Loopback",
    database: 0,
    time: 100,
    queues: [
      {
        name: "reports",
        alias: "reports",
        definitions: [],
        workers: [],
        concurrency: 1,
        execution: "inline",
        totals: {
          active: 1,
          wait: 0,
          paused: 0,
          prioritized: 0,
          delayed: 0,
          "waiting-children": 0,
          completed: 0,
          failed: 0,
        },
      },
    ],
    jobs: [
      {
        id: "requeued",
        name: "export",
        state: "active",
        created: 50,
        started: 90,
        attemptsStarted: 2,
        attemptsMade: 0,
        attempts: 1,
      },
    ],
  };
  vi.stubGlobal("fetch", async () => Response.json(snapshot));
  vi.stubGlobal("setInterval", vi.fn());
  try {
    await import("../src/cli/jobs-dashboard/dashboard");
    await expect
      .poll(() => document.querySelector("#rows tbody")?.textContent)
      .toContain("requeued");
    expect(document.querySelector('[data-field="Attempts / limit"]')?.textContent).toBe("0 / 1");
    expect(document.querySelector('[data-field="Starts"]')?.textContent).toBe("2");
  } finally {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  }
});
