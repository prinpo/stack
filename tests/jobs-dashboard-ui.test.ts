// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, test, vi } from "vite-plus/test";

import { ApiProvider, captureSession, queryClient } from "../src/cli/jobs-dashboard/client";
import { Dashboard } from "../src/cli/jobs-dashboard/features/dashboard";

function renderDashboard() {
  history.replaceState(null, "", "/#secret");
  captureSession();
  render(createElement(ApiProvider, { children: createElement(Dashboard) }));
}

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});

const snapshot = {
  profile: "development",
  transport: "Loopback",
  database: 0,
  time: 100,
  activity: {
    range: "1h",
    buckets: [{ start: 0, end: 100, completed: 0, failed: 0 }],
    duration: { median: null, p95: null, sampleSize: 0 },
  },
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

function mount() {
  const fetch = vi.fn(async (url: string) => {
    const params = new URL(url, "http://localhost").searchParams;
    const id = params.get("id");
    return Response.json({
      ...snapshot,
      job: id ? { ...snapshot.jobs[0], id, events: [] } : null,
      activity: { ...snapshot.activity, range: params.get("range") },
    });
  });
  vi.stubGlobal("fetch", fetch);
  renderDashboard();
  return fetch;
}

test("the jobs dashboard compares attempts made to the limit and reports starts separately", async () => {
  mount();
  await screen.findByText("requeued");
  expect(document.querySelector('[data-field="Attempts / limit"]')?.textContent).toBe("0 / 1");
  expect(document.querySelector('[data-field="Starts"]')?.textContent).toBe("2");
  expect(document.querySelector("details, summary")).toBeNull();
});

test("payload visibility stays in the sidebar when automatic updates are toggled", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({ ...snapshot, remote: true, redisUri: "rediss://example/4", payloads: true }),
  );
  renderDashboard();
  await screen.findByText("requeued");
  const header = screen.getByRole("banner");
  const sidebar = screen.getByRole("complementary");
  for (const action of ["Pause", "Resume"]) {
    expect(header.textContent).not.toContain("Payloads");
    expect(header.textContent).toContain("Remote · development");
    expect(sidebar.textContent).toContain("Payloads visible");
    fireEvent.click(within(header).getByLabelText(`${action} automatic updates`));
  }
});

test("period and state filters request the selected view while automatic updates are paused", async () => {
  const fetch = mount();
  await screen.findByText("requeued");
  fireEvent.click(screen.getByLabelText("Pause automatic updates"));
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("15m"));
  await waitFor(() => expect(screen.getByText("15m").getAttribute("aria-pressed")).toBe("true"));
  fireEvent.click(screen.getByRole("button", { name: /^Active/ }));
  await screen.findByText(/Active · 1 retained · Page 1 of 1/);
  expect(fetch.mock.calls.at(-1)?.[0]).toContain("range=15m&state=active");
  expect(screen.getByLabelText("Resume automatic updates")).toBeTruthy();
});

test("an exact lookup preserves search and renders untrusted job IDs as text", async () => {
  const fetch = mount();
  const search = await screen.findByRole("searchbox");
  const id = "<svg onload=alert(1)> &";
  fireEvent.change(search, { target: { value: id } });
  fireEvent.keyDown(search, { key: "Enter" });
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText(id)).toBeTruthy();
  expect(dialog.querySelector("svg[onload]")).toBeNull();
  expect(new URL(fetch.mock.calls.at(-1)![0], "http://localhost").searchParams.get("id")).toBe(id);
  fireEvent.click(await within(dialog).findByText("Data & logs"));
  expect(await within(dialog).findByText("--payloads")).toBeTruthy();
  fireEvent.click(within(dialog).getByText("Close"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect((search as HTMLInputElement).value).toBe(id);
});

test("unavailable telemetry is distinguished from empty data", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({
      ...snapshot,
      activity: { ...snapshot.activity, buckets: [] },
      queues: [{ ...snapshot.queues[0], workers: null }],
    }),
  );
  renderDashboard();
  await screen.findByText("Activity unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Workers unknown" }));
  expect(await screen.findByText("Worker discovery unavailable")).toBeTruthy();
});

test("the private fragment is removed and kept only for this tab", () => {
  history.replaceState(null, "", "/#private");
  captureSession();
  expect(sessionStorage.getItem("stack-jobs")).toBe("private");
  expect(location.hash).toBe("");
  captureSession();
  expect(sessionStorage.getItem("stack-jobs")).toBe("private");
  expect(localStorage.length).toBe(0);
});

test("a pinned activity interval opens matching failed jobs across live refreshes", async () => {
  let start = 1000;
  const fetch = vi.fn(async (url: string) => {
    const params = new URL(url, "http://localhost").searchParams;
    return Response.json({
      ...snapshot,
      activity: {
        ...snapshot.activity,
        buckets: [{ start, end: start + 120000, completed: 0, failed: 3 }],
      },
      interval: params.has("start") ? { start: 1000, end: 121000, total: 3 } : null,
    });
  });
  vi.stubGlobal("fetch", fetch);
  renderDashboard();
  fireEvent.click(await screen.findByLabelText("Inspect jobs by interval"));
  start += 3000;
  fireEvent.click(screen.getByLabelText("Refresh now"));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("button", { name: "3 failed" }));
  await screen.findByLabelText("Clear time interval");
  expect(Object.fromEntries(new URL(fetch.mock.calls.at(-1)![0]).searchParams)).toMatchObject({
    start: "1000",
    state: "failed",
  });
  fireEvent.click(screen.getByLabelText("Clear time interval"));
  await waitFor(() => expect(screen.queryByLabelText("Clear time interval")).toBeNull());
  expect(fetch.mock.calls.at(-1)?.[0]).not.toContain("start=");
});

test("a failed refresh keeps the last snapshot visible and marks it stale", async () => {
  const fetch = mount();
  await screen.findByText("requeued");
  fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
  fireEvent.click(screen.getByLabelText("Refresh now"));
  await screen.findByText(/Showing the last snapshot/);
  expect(screen.getByText("requeued")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Refresh now"));
  await waitFor(() => expect(screen.queryByText(/Showing the last snapshot/)).toBeNull());
});

test("job actions validate edits before submitting and open the new clone by ID", async () => {
  const post = vi.fn();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (new URL(url).pathname === "/actions") {
      post(init);
      return Response.json({ id: "copy-2" });
    }
    const id = new URL(url, "http://localhost").searchParams.get("id");
    return Response.json({
      ...snapshot,
      actions: true,
      payloads: true,
      queues: [{ ...snapshot.queues[0], definitions: [{ name: "export", phases: ["reading"] }] }],
      job: id
        ? {
            ...snapshot.jobs[0],
            state: "wait",
            held: false,
            id,
            events: [],
            payload: { input: "old", inputVersion: "first", logs: [] },
          }
        : null,
    });
  });
  renderDashboard();
  fireEvent.click(await screen.findByText("requeued"));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(await dialog.findByText("Actions"));
  fireEvent.click(await dialog.findByText("Clone job"));
  const input = await dialog.findByLabelText("Input JSON");
  expect((input as HTMLTextAreaElement).value).toBe('"old"');
  fireEvent.change(input, { target: { value: "invalid" } });
  fireEvent.click(dialog.getByRole("button", { name: "Clone job" }));
  expect(await dialog.findByText(/Enter valid JSON/)).toBeTruthy();
  expect(post).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: '"new"' } });
  fireEvent.click(dialog.getByText("Data & logs"));
  expect(await dialog.findByText("Stored input")).toBeTruthy();
  fireEvent.click(dialog.getByText("Actions"));
  expect((await dialog.findByLabelText<HTMLTextAreaElement>("Input JSON")).value).toBe('"new"');
  fireEvent.click(dialog.getByRole("button", { name: "Clone job" }));
  await dialog.findByText("copy-2");
  expect(post).toHaveBeenCalledOnce();
  expect(new Headers(post.mock.calls[0][0].headers).get("authorization")).toBe("Bearer secret");
  expect(JSON.parse(post.mock.calls[0][0].body)).toMatchObject({
    operation: "clone",
    version: "first",
    input: '"new"',
    queue: 0,
    id: "requeued",
  });
});

test("the header shows the masked URI and worker rows stay fixed through missing checks and reconnection", async () => {
  let step = 0;
  const worker = {
    id: "42",
    name: "processor",
    age: 40,
    idle: 0,
    identity: {
      id: "worker-id",
      host: "host-a",
      pid: 72,
      service: "billing",
      started: 1000,
      concurrency: 8,
    },
  };
  const other = {
    ...worker,
    name: "renderer",
    id: "43",
    identity: { ...worker.identity, id: "second-id", service: "media", pid: 73 },
  };
  const observations = [[worker, other], [other], null, [other, { ...worker, id: "101" }]];
  vi.stubGlobal("fetch", async () =>
    Response.json({
      ...snapshot,
      redisUri: "rediss://••••:••••@example/4",
      time: [41000, 42000, 45000, 48000][step],
      queues: [{ ...snapshot.queues[0], workers: observations[step] }],
    }),
  );
  renderDashboard();
  await within(screen.getByRole("banner")).findByText("rediss://••••:••••@example/4");
  fireEvent.click(screen.getByText("2 workers", { selector: "button" }));
  await screen.findByText("worker-id");
  expect(screen.getByText("billing")).toBeTruthy();
  expect(screen.getByText("host-a / 72")).toBeTruthy();
  const row = screen.getByText("worker-id").closest("tr")!;
  const bar = within(row).getByLabelText("Connected on 1 of 1 observations");
  expect(bar.children).toHaveLength(30);
  expect(bar.nextElementSibling?.textContent).toBe("1/1 checks");
  for (const text of ["Last seen 1.0 s ago", "Check unavailable", "#101"]) {
    step++;
    fireEvent.click(screen.getByLabelText("Refresh now"));
    await within(row).findByText(text);
    expect(row.previousElementSibling).toBeNull();
    expect(bar.children).toHaveLength(30);
  }
  expect(bar.getAttribute("aria-label")).toBe("Connected on 2 of 3 observations");
  expect([...bar.children].slice(-4).map((el) => el.getAttribute("data-seen"))).toEqual([
    "true",
    "false",
    null,
    "true",
  ]);
});

test("pausing cancels the active refresh and a late response cannot replace the frozen snapshot", async () => {
  const pending = Promise.withResolvers<Response>();
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json(snapshot));
  vi.stubGlobal("fetch", fetch);
  renderDashboard();
  await screen.findByText("requeued");
  const [url, init] = fetch.mock.calls[0];
  expect(new Headers(init.headers).get("authorization")).toBe("Bearer secret");
  expect(url).not.toContain("secret");
  expect(
    JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.queryKey),
    ),
  ).not.toContain("secret");
  fetch.mockReturnValueOnce(pending.promise);
  fireEvent.click(screen.getByLabelText("Refresh now"));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByLabelText("Pause automatic updates"));
  expect(fetch.mock.calls[1][1].signal?.aborted).toBe(true);
  pending.resolve(Response.json({ ...snapshot, jobs: [] }));
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(screen.getByText("requeued")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Resume automatic updates"));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
});

test("an expired session stops polling and leaves the last successful selection on screen", async () => {
  const fetch = mount();
  await screen.findByText("requeued");
  fetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
  fireEvent.click(screen.getByText("15m"));
  await screen.findByText(/Session expired/);
  await screen.findByLabelText("Resume automatic updates");
  expect(screen.getByText("1h").getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("requeued")).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("a successful change refreshes the same job while automatic updates stay paused", async () => {
  let changed = false;
  const post = vi.fn();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (init.method === "POST") {
      if (typeof init.body !== "string") throw new Error("Expected a JSON body");
      post(JSON.parse(init.body));
      changed = true;
      return Response.json({ id: "requeued" });
    }
    const selected = new URL(url).searchParams.has("id");
    return Response.json({
      ...snapshot,
      actions: true,
      queues: [{ ...snapshot.queues[0], definitions: [{ name: "export", phases: ["reading"] }] }],
      job: selected
        ? { ...snapshot.jobs[0], state: changed ? "delayed" : "wait", held: changed, events: [] }
        : null,
    });
  });
  renderDashboard();
  await screen.findByText("requeued");
  fireEvent.click(screen.getByLabelText("Pause automatic updates"));
  fireEvent.click(screen.getByText("requeued"));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(await dialog.findByText("Actions"));
  fireEvent.click(await dialog.findByText("Pause job"));
  fireEvent.click(dialog.getByRole("button", { name: "Pause job" }));
  await dialog.findByText("Resume job");
  expect(post).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ operation: "pause", id: "requeued" }),
  );
  expect(screen.getByLabelText("Resume automatic updates")).toBeTruthy();
});
