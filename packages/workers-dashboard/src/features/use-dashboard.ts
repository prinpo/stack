import { hashKey, useQuery } from "@prinpo/stack/query";
import { useEffect, useState } from "react";

import { type Selection, type Snapshot, eden, queryClient, standalone } from "../client";
import { pageSize, retained } from "../pagination";
import { type Sample, recordSample } from "./history";

function snapshotError(status: number, cause: unknown) {
  if (status === 401)
    return standalone
      ? "Access expired. Sign in through your proxy and reload."
      : "Session expired. Open the full private link printed by stack jobs dashboard.";
  if (status === 400) return "Invalid job ID or page. Check your selection.";
  if (!status || cause instanceof Error)
    return "Disconnected. Check that the dashboard is running.";
  return "Snapshot unavailable. Check Redis, credentials and read permissions.";
}

export function useDashboard() {
  const [query, setQuery] = useState<Selection>({ queue: 0, page: 0, range: "1h" });
  const [live, setLive] = useState(true);
  const [samples, setSamples] = useState<Sample[]>([]);
  // Keep the last successful selection with its data, even when a new selection fails.
  const [result, setResult] = useState<{ data: Snapshot; query: Selection }>();
  const { data, dataUpdatedAt, error, isFetching, refetch } = useQuery(
    eden.snapshot.get.queryOptions(query, {
      eden: { abortOnUnmount: true },
      // An access proxy can return a login page with HTTP 200 after a redirect.
      // Reject it before comparing deployment scopes or recording samples.
      select: (snapshot) =>
        Array.isArray(snapshot?.queues) && Array.isArray(snapshot.jobs) && snapshot.activity
          ? snapshot
          : null,
      refetchInterval: live ? 3000 : false,
      refetchOnWindowFocus: live,
    }),
  );

  useEffect(() => {
    if (!data) return;
    if (query.page > 0 && retained(data, query) <= query.page * pageSize) {
      setQuery({ ...query, page: 0 });
      return;
    }
    if (result && result.data.scope !== data.scope) {
      // A rollout can remap an index to an unrelated queue, prefix or database.
      // Discard the selection, inspector and all historical samples together.
      location.reload();
      return;
    }
    setResult({ data, query });
    setSamples((previous) => recordSample(previous, data));
  }, [data, query]);

  function navigate(next: Selection) {
    if (standalone && result) next = { ...next, scope: result.data.scope };
    // Re-selecting a job after changing it must refresh even with polling paused.
    if (hashKey(eden.snapshot.get.queryKey(next)) === hashKey(eden.snapshot.get.queryKey(query)))
      void refetch();
    else setQuery(next);
  }
  const message = error
    ? snapshotError(error.status, error.value)
    : data === null
      ? "Unexpected dashboard response. If you use an access proxy, sign in and reload."
      : undefined;
  useEffect(() => {
    if (error?.status === 409) location.reload();
    if (error?.status === 401 || data === null) setLive(false);
  }, [error, data, dataUpdatedAt]);

  function toggleLive(next: boolean) {
    setLive(next);
    if (next) void refetch();
    else void queryClient.cancelQueries(eden.snapshot.get.queryFilter());
  }
  return {
    query,
    navigate,
    result,
    samples,
    live,
    setLive: toggleLive,
    refresh: () => void refetch(),
    error: message,
    busy: isFetching,
  };
}
