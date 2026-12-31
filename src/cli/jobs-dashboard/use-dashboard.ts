import { useEffect, useRef, useState } from "react";

import type { Sample } from "./activity";
import type { Selection, Snapshot } from "./inspect";

export const historySize = 30;

export function sessionToken() {
  const fragment = location.hash.slice(1);
  if (fragment) {
    history.replaceState(null, "", "/");
    sessionStorage.setItem("stack-jobs", fragment);
  }
  return fragment || sessionStorage.getItem("stack-jobs") || "";
}

function url(query: Selection) {
  const params = new URLSearchParams({ queue: String(query.queue), page: String(query.page) });
  if (query.range) params.set("range", query.range);
  if (query.start !== undefined) params.set("start", String(query.start));
  if (query.holds) params.set("holds", "1");
  if (query.id) params.set("id", query.id);
  if (query.state) params.set("state", query.state);
  return "/snapshot?" + params;
}

export function useDashboard(token: string) {
  const [query, navigate] = useState<Selection>({ queue: 0, page: 0, range: "1h" });
  const [result, setResult] = useState<{ data: Snapshot; query: Selection }>();
  const [samples, setSamples] = useState<Sample[]>([]);
  const [live, setLive] = useState(true);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const previous = useRef<{ query: Selection; revision: number } | null>(null);
  const refresh = () => setRevision((value) => value + 1);

  useEffect(() => {
    // Changing only the poll switch must freeze the displayed snapshot.
    const manual = previous.current?.query !== query || previous.current.revision !== revision;
    previous.current = { query, revision };
    if (!live && !manual) {
      setBusy(false);
      return;
    }
    let request: AbortController | undefined;
    async function read() {
      if (request) return;
      const controller = new AbortController();
      request = controller;
      setBusy(true);
      try {
        const response = await fetch(url(query), {
          headers: { Authorization: "Bearer " + token },
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!response.ok) {
          if (response.status === 401) {
            setLive(false);
            setError(
              "Session expired. Open the full private link printed by stack jobs dashboard.",
            );
          } else if (response.status === 400) {
            setError("Invalid job ID or page. Check your selection.");
          } else setError("Snapshot unavailable. Check Redis, credentials and read permissions.");
          return;
        }
        const data: Snapshot = await response.json();
        if (controller.signal.aborted) return;
        if (
          query.state &&
          query.page > 0 &&
          (query.holds
            ? data.heldCount
            : (data.interval?.total ?? data.queues[query.queue].totals[query.state])) <=
            query.page * 25
        ) {
          navigate({ ...query, page: 0 });
          return;
        }
        setResult({ data, query });
        setSamples((previous) => {
          const sample = {
            time: data.time,
            totals: data.queues.map((q) => q.totals),
            connections: data.queues.map((q) =>
              q.workers ? new Map(q.workers.map((w) => [w.identity?.id ?? w.id, w])) : null,
            ),
          };
          // Coalesce rapid navigation only when the worker identities are unchanged.
          // Otherwise the last sighting could disappear on an immediate refresh.
          const last = previous.at(-1);
          const replace =
            last &&
            sample.time - last.time < 2000 &&
            sample.connections.every((current, i) => {
              const prior = last.connections[i];
              if (!current || !prior) return current === prior;
              return (
                current.size === prior.size && [...current.keys()].every((id) => prior.has(id))
              );
            });
          return [...(replace ? previous.slice(0, -1) : previous.slice(1 - historySize)), sample];
        });
        setError(undefined);
      } catch {
        if (!controller.signal.aborted)
          setError("Disconnected. Check that the dashboard is running.");
      } finally {
        if (!controller.signal.aborted) setBusy(false);
        request = undefined;
      }
    }
    void read();
    function poll() {
      if (!document.hidden) void read();
    }
    const timer = live ? setInterval(poll, 3000) : undefined;
    if (live) document.addEventListener("visibilitychange", poll);
    return () => {
      request?.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [token, query, revision, live]);
  return { query, navigate, result, samples, live, setLive, refresh, error, busy };
}
