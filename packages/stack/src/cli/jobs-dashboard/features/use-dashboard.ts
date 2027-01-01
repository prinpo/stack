import { hashKey, useQuery } from "@prinpo/stack/query";
import { useEffect, useState } from "react";

import { type Selection, type Snapshot, eden, queryClient } from "../client";
import { pageSize, retained } from "../pagination";
import { type Sample, recordSample } from "./history";

function snapshotError(status: number, cause: unknown) {
  if (status === 401)
    return "Session expired. Open the full private link printed by stack jobs dashboard.";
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
  const { data, error, isFetching, refetch } = useQuery(
    eden.snapshot.get.queryOptions(query, {
      eden: { abortOnUnmount: true },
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
    setResult({ data, query });
    setSamples((previous) => recordSample(previous, data));
  }, [data, query]);

  function navigate(next: Selection) {
    // Re-selecting a job after changing it must refresh even with polling paused.
    if (hashKey(eden.snapshot.get.queryKey(next)) === hashKey(eden.snapshot.get.queryKey(query)))
      void refetch();
    else setQuery(next);
  }
  const message = error && snapshotError(error.status, error.value);
  useEffect(() => {
    if (error && error.status === 401) setLive(false);
  }, [error]);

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
    error: message ?? undefined,
    busy: isFetching,
  };
}
