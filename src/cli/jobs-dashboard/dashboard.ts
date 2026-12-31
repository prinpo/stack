import type { Selection, Snapshot } from "./inspect";
import type { State } from "./queries";

type Job = Snapshot["jobs"][number];
type Queue = Snapshot["queues"][number];
const labels = {
  active: "Active",
  wait: "Waiting",
  paused: "Paused",
  prioritized: "Prioritized",
  delayed: "Delayed",
  "waiting-children": "Waiting for children",
  completed: "Completed",
  failed: "Failed",
  unknown: "Unknown",
};
const element = (id: string) => document.getElementById(id)!;
const state = element("state") as HTMLSelectElement;
const term = element("term") as HTMLInputElement;
const dialog = document.querySelector("dialog")!;
const selection: Selection = { queue: 0, page: 0 };
let snapshot: Snapshot | undefined;
let tab = "Jobs";
let live = true;
let pending: AbortController | undefined;
const token = location.hash.slice(1) || sessionStorage.getItem("stack-jobs");
if (location.hash) {
  history.replaceState(null, "", "/");
  sessionStorage.setItem("stack-jobs", token ?? "");
}

// All application strings are text, including job IDs, logs and errors.
function escape(value: unknown) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
function render(id: string, html: string) {
  const node = element(id);
  if (node.innerHTML === html) return;
  const focus = document.activeElement;
  const key = focus instanceof HTMLElement && node.contains(focus) ? focus.dataset.key : undefined;
  node.innerHTML = html;
  if (key)
    node
      .querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)
      ?.focus({ preventScroll: true });
}

function duration(ms: number) {
  if (ms < 1000) return Math.max(0, ms) + " ms";
  if (ms < 60000) return (ms / 1000).toFixed(1) + " s";
  if (ms < 3600000) return Math.floor(ms / 60000) + "m " + Math.floor((ms / 1000) % 60) + "s";
  return Math.floor(ms / 3600000) + "h " + Math.floor((ms / 60000) % 60) + "m";
}
function time(ms: number) {
  return ms ? new Date(ms).toLocaleString() : "—";
}
function elapsed(job: Job) {
  if (!job.started || (!job.finished && job.state !== "active")) return "—";
  return duration((job.finished || snapshot!.time) - job.started);
}
function badge(status: Job["state"]) {
  return `<span class="badge ${status}">${labels[status]}</span>`;
}
function progress(job: Job) {
  const step = job.progress;
  if (!step) return "Unavailable";
  if (!step.percent && step.phase === "processing") return '<span class="muted">No update</span>';
  return `<div class="step"><span>${escape(step.phase)}</span> ${step.percent}%</div><progress max="100" value="${step.percent}"></progress>`;
}
function block(title: string, value: unknown) {
  if (value === undefined) return "";
  return `<h3>${title}</h3><pre>${escape(typeof value === "string" ? value : JSON.stringify(value, null, 2))}</pre>`;
}
function empty(title: string, hint: string) {
  return `<div class="empty"><strong>${title}</strong>${hint}</div>`;
}
function table(headers: string[], rows: string) {
  return `<table><thead><tr>${headers.map((label) => `<th>${label}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table>`;
}
function renderJobs(jobs: Job[], queue: Queue) {
  const search = term.value.toLowerCase();
  const matches = jobs.filter((job) =>
    [job.name, job.id].some((value) => value.toLowerCase().includes(search)),
  );
  const rows = matches
    .map(
      (job) => `<tr>
    <td><button class="job" data-key="job-${escape(job.id)}" data-id="${escape(job.id)}"><strong>${escape(job.name)}</strong><code>${escape(job.id)}</code></button></td>
    <td>${badge(job.state)}</td><td>${progress(job)}</td>
    <td data-field="Attempts / limit">${job.attemptsMade} / ${job.attempts ?? "—"}</td>
    <td data-field="Starts">${job.attemptsStarted}</td>
    <td data-field="Duration">${elapsed(job)}</td>
    <td data-field="Enqueued" title="${time(job.created)}">${duration(snapshot!.time - job.created)} ago</td>
  </tr>`,
    )
    .join("");
  render(
    "rows",
    matches.length
      ? table(
          ["Job / ID", "State", "Progress", "Attempts / limit", "Starts", "Duration", "Enqueued"],
          rows,
        )
      : search
        ? empty("No matches on this page", "Try another state or use Open ID for an exact lookup.")
        : empty(
            "No retained jobs here",
            "New jobs appear automatically while live updates are on.",
          ),
  );
  const page = selection.page;
  const total = selection.state ? queue.totals[selection.state] : 0;
  render(
    "pager",
    selection.state
      ? `<span>Page ${page + 1} · ${total.toLocaleString()} retained${total > 10000 ? " · First 10,000 available" : ""}</span>
    <button data-key="prev" data-page="-1" ${page ? "" : "disabled"}>Previous</button><button data-key="next" data-page="1" ${page < 399 && total > (page + 1) * 25 ? "" : "disabled"}>Next</button>`
      : "<span>Up to 8 per state · Select a state to browse more</span>",
  );
}
function renderTab() {
  if (!snapshot) return;
  const queue = snapshot.queues[selection.queue];
  const tabs = ["Jobs", "Workers", "Definitions"];
  render(
    "tabs",
    tabs
      .map(
        (name, i) =>
          `<button data-key="${name}" data-tab="${name}" aria-pressed="${name === tab}">${name} <span>${["", queue.workers?.length ?? "?", queue.definitions.length][i]}</span></button>`,
      )
      .join(""),
  );
  element("filters").hidden = tab !== "Jobs";
  element("pager").hidden = tab !== "Jobs";
  if (tab === "Jobs") return renderJobs(snapshot.jobs, queue);
  if (tab === "Workers") {
    const rows = queue.workers
      ?.map(
        (worker) =>
          `<tr><td>${escape(worker.name || "Unnamed worker")}</td><td data-field="Client ID">${escape(worker.id)}</td><td data-field="Connected">${duration(worker.age * 1000)}</td><td data-field="Client idle">${duration(worker.idle * 1000)}</td></tr>`,
      )
      .join("");
    render(
      "rows",
      (rows
        ? table(["Worker", "Client ID", "Connected", "Client idle"], rows)
        : queue.workers
          ? empty("No worker connections detected", "Check the worker process and queue prefix.")
          : empty(
              "Worker discovery unavailable",
              "Redis must allow INFO clients and CLIENT LIST, with at most 1,000 connected clients.",
            )) +
        '<p class="note">Matching BullMQ connections only. Connection age and idle time do not measure handler health.</p>',
    );
  } else {
    render(
      "rows",
      queue.definitions
        .map(
          (definition) => `<article><strong>${escape(definition.name)}</strong>
      <p>Input validator · ${escape(definition.vendor)}</p>
      <div class="phases">${definition.phases.map((phase) => `<code>${escape(phase)}</code>`).join("")}</div>
      ${block("Configured defaults", Object.keys(definition.defaults).length ? definition.defaults : "BullMQ defaults")}</article>`,
        )
        .join("") +
        '<p class="note">From the local registry. Phases are allowed values, with no required order.</p>',
    );
  }
}

function renderDetails(job: Snapshot["job"], queue: Queue) {
  if (!job)
    return render(
      "details",
      empty("Job unavailable", "Check the ID and queue. Redis may have removed the job."),
    );
  const payload = job.payload;
  const selector = /^[a-zA-Z0-9._:-]+$/.test(job.id) ? job.id : "<job-id>";
  const logs =
    "bunx --no-install stack logs --env " +
    snapshot!.profile +
    " --where 'jobId=" +
    selector +
    "' --json";
  const definition = queue.definitions.find((item) => item.name === job.name);
  const fields = {
    Enqueued: time(job.created),
    "Latest start": time(job.started),
    Finished: time(job.finished),
    "Latest duration": elapsed(job),
    "Attempts started": job.attemptsStarted,
    "Attempts made": job.attemptsMade,
    "Attempt limit": job.attempts ?? "—",
    Stalls: job.stalls,
    Delay: duration(job.delay),
    Priority: job.priority,
    Worker: job.worker || "Unrecorded",
  };
  render(
    "details",
    `<section>${badge(job.state)}<h1>${escape(job.name)}</h1><code>${escape(job.id)}</code>
    <h3>Last progress</h3>${progress(job)}
    <p>${definition ? "Declared phases · " + escape(definition.phases.join(", ")) : "No local definition"}</p>
    <dl>${Object.entries(fields)
      .map(([key, value]) => `<dt>${key}</dt><dd>${escape(value)}</dd>`)
      .join("")}</dl>
    <h3>Recent events</h3><p>Newest first, from the last 100 queue events. Older steps may be missing.</p>
    ${job.events.map((event) => `<div class="event"><time>${time(event.time)}</time><strong>${escape(event.event)}</strong>${event.progress ? " · " + escape(event.progress.phase) + " " + event.progress.percent + "%" : ""}</div>`).join("") || "No matching events retained"}
    </section><section>${
      payload
        ? [
            block(
              job.state === "failed" ? "Failure" : "Previous attempt error",
              payload.error ?? undefined,
            ),
            block("Deferred failure", payload.deferredFailure ?? undefined),
            block("Stack traces", payload.traces),
            block("Stored input", payload.input),
            block("Output", payload.output === undefined ? "No result retained" : payload.output),
            block(
              "BullMQ logs · last " + payload.logs.length + " of " + payload.logCount,
              payload.logs.join("\n") || "No log lines retained",
            ),
            block("Stored options", payload.options),
            block("Parent", payload.parent ?? undefined),
            block("Deduplication ID", payload.deduplication ?? undefined),
            block("Repeat key", payload.repeat ?? undefined),
          ].join("")
        : "<h3>Payloads hidden</h3><p>Restart with --payloads to inspect stored inputs, outputs, errors, options and BullMQ logs. These can contain secrets.</p>"
    }
    ${block("Stack handler logs", logs)}
    <p>Run locally for persisted evlog events. For remote workers, search their log destination by queue and jobId.</p></section>`,
  );
}

// Keep aggregate samples in this tab only. Uneven polling intervals (manual
// refresh, background tabs) use their actual elapsed time on the x axis.
const samples: { time: number; totals: Queue["totals"][] }[] = [];
function trend(state: State) {
  if (samples.length < 2) return "";
  const first = samples[0].time;
  const span = samples.at(-1)!.time - first;
  if (span <= 0) return "";
  const values = samples.map((sample) => sample.totals[selection.queue][state]);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const points = values
    .map((value, i) => {
      const x = 2 + (96 * (samples[i].time - first)) / span;
      const y = min === max ? 15 : 26 - (22 * (value - min)) / (max - min);
      return x + "," + y;
    })
    .join(" ");
  return `<svg viewBox="0 0 100 30" role="img"><title>Last ${duration(span)} · Min ${min} · Max ${max}</title><polyline points="${points}"/></svg>`;
}

function draw(data: Snapshot) {
  samples.push({ time: data.time, totals: data.queues.map((queue) => queue.totals) });
  if (samples.length > 30) samples.shift();
  snapshot = data;
  element("workspace").hidden = false;
  const queue = data.queues[selection.queue];
  render(
    "target",
    `<b class="${data.remote ? "warn" : ""}">${data.remote ? "Remote enabled · " : ""}${escape(data.profile)}</b> ${escape(data.transport)} · DB ${data.database} · Read only · <b class="${data.payloads ? "warn" : ""}">Payloads ${data.payloads ? "visible" : "hidden"}</b>`,
  );
  element("count").textContent = String(data.queues.length);
  render(
    "queues",
    data.queues
      .map(
        (
          item,
          index,
        ) => `<button data-key="q${index}" data-queue="${index}" aria-pressed="${index === selection.queue}"><strong>${escape(item.name)}</strong>
    <small>${item.paused ? "Paused" : item.totals.active + " active"} · ${item.totals.wait + item.totals.prioritized + item.totals.paused} queued</small></button>`,
      )
      .join(""),
  );
  render(
    "heading",
    `<h1>${escape(queue.name)} ${queue.paused ? badge("paused") : ""}</h1>
    <p>${queue.alias !== queue.name ? "Registry · " + escape(queue.alias) + " / " : ""}${queue.workers ? queue.workers.length + " worker connection" + (queue.workers.length === 1 ? "" : "s") : "Workers unavailable"} · Configured concurrency ${queue.concurrency} · ${escape(queue.execution)} execution</p>`,
  );
  const metrics = ["active", "wait", "delayed", "completed", "failed"] as const;
  render(
    "totals",
    metrics
      .map(
        (key) =>
          `<button class="${key}" data-key="${key}" data-state="${key}" aria-pressed="${selection.state === key}"><span>${labels[key]}</span><div><strong>${queue.totals[key].toLocaleString()}</strong>${trend(key)}</div></button>`,
      )
      .join(""),
  );
  render(
    "state",
    '<option value="">All states</option>' +
      Object.entries(queue.totals)
        .map(([key, count]) => `<option value="${key}">${labels[key as State]} (${count})</option>`)
        .join(""),
  );
  state.value = selection.state ?? "";
  renderTab();
  if (selection.id) {
    element("jobTitle").textContent =
      data.profile + " / " + queue.name + " · Payloads " + (data.payloads ? "visible" : "hidden");
    renderDetails(data.job, queue);
  }
}

function notice(message: string) {
  if (message && dialog.open) render("details", empty("Cannot load this job", message));
  element("notice").hidden = !message;
  element("notice").textContent = message;
}
function status() {
  element("live").textContent = live ? "Pause" : "Resume";
  element("status").classList.toggle("online", live && !!snapshot && !!element("notice").hidden);
  element("status").textContent =
    (live ? "Live" : "Paused") +
    (snapshot ? " · " + new Date(snapshot.time).toLocaleTimeString() : "");
}
async function refresh() {
  pending?.abort();
  const controller = new AbortController();
  pending = controller;
  const params = new URLSearchParams({
    queue: String(selection.queue),
    page: String(selection.page),
  });
  if (selection.state) params.set("state", selection.state);
  if (selection.id) params.set("id", selection.id);
  try {
    const response = await fetch("/snapshot?" + params, {
      headers: { Authorization: "Bearer " + token },
      signal: controller.signal,
    });
    if (response.status === 401) {
      live = false;
      notice("Open the full private link printed by stack jobs dashboard.");
    } else if (response.status === 400) {
      notice("Invalid job ID or page. Check your selection.");
    } else if (!response.ok) {
      notice(
        "Snapshot unavailable. Check Redis, credentials and read permissions. Displayed data may be stale.",
      );
    } else {
      const result: Snapshot = await response.json();
      if (controller.signal.aborted) return;
      draw(result);
      notice("");
    }
  } catch {
    if (!controller.signal.aborted)
      notice("Disconnected. Check that the dashboard is running. Displayed data may be stale.");
  } finally {
    if (pending === controller) {
      pending = undefined;
      status();
      if (!element("notice").hidden) element("status").textContent = "Offline";
    }
  }
}

function changeState(next?: State) {
  selection.page = 0;
  selection.state = next;
  tab = "Jobs";
  void refresh();
}
function openJob(id: string) {
  selection.id = id;
  render("details", empty("Loading job…", ""));
  element("jobTitle").textContent = "Job details";
  dialog.showModal();
  dialog.scrollTop = 0;
  void refresh();
}
element("close").onclick = () => dialog.close();
dialog.onclose = () => {
  delete selection.id;
  pending?.abort();
  element("details").replaceChildren();
  if (!element("notice").hidden) void refresh();
};
element("live").onclick = () => {
  live = !live;
  status();
  if (live) void refresh();
};
element("refresh").onclick = () => void refresh();
element("search").onsubmit = (event) => {
  event.preventDefault();
  if (term.value) openJob(term.value);
};
term.oninput = renderTab;
state.onchange = () => changeState((state.value as State) || undefined);
element("workspace").onclick = (event) => {
  if (!(event.target instanceof Element)) return;
  const button = event.target.closest("button");
  if (!button) return;
  const data = button.dataset;
  if (data.queue) {
    selection.queue = Number(data.queue);
    snapshot = undefined;
    render("rows", empty("Loading queue…", ""));
    term.value = "";
    changeState();
  } else if (data.tab) {
    tab = data.tab;
    renderTab();
  } else if (data.state) changeState(data.state as State);
  else if (data.page) {
    selection.page += Number(data.page);
    void refresh();
  } else if (data.id) openJob(data.id);
};
setInterval(() => {
  if (live && !pending && !document.hidden) void refresh();
}, 3000);
void refresh();
