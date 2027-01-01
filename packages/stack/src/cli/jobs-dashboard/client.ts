import { createApiClient, type inferInput, type inferOutput } from "@prinpo/stack/query";

import type { App } from "./server/app";

export type Selection = inferInput<typeof eden.snapshot.get>;
export type State = NonNullable<Selection["state"]>;
export type Snapshot = inferOutput<typeof eden.snapshot.get>;

export function captureSession() {
  const fragment = location.hash.slice(1);
  if (!fragment) return;
  history.replaceState(null, "", "/");
  sessionStorage.setItem("stack-jobs", fragment);
}

export const { eden, queryClient, ApiProvider } = createApiClient<App>(location.origin, {
  treaty: {
    // ISO strings in job IDs and arbitrary JSON must survive editing unchanged.
    parseDate: false,
    headers: () => ({ authorization: "Bearer " + (sessionStorage.getItem("stack-jobs") ?? "") }),
  },
  query: {
    defaultOptions: {
      // The loopback server is reachable offline. Never queue a job change for replay.
      queries: { networkMode: "always", retry: false, gcTime: 0, refetchOnReconnect: false },
      mutations: { networkMode: "always", retry: false, gcTime: 0 },
    },
  },
});
