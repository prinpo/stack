import { Elysia } from "@prinpo/stack/server";

import type { DashboardStore } from "./store";

import { changeJob } from "./actions";
import { inspect } from "./inspect";
import { actionBody, snapshotQuery } from "./validation";

export function dashboardApp(
  store: DashboardStore,
  token: string,
  session: {
    profile: string;
    remote: boolean;
    payloads: boolean;
    actions: boolean;
  },
) {
  const { database, transport, redisUri } = store.target;
  let requests = 0;
  let writing = false;

  return (
    new Elysia({ strictPath: true })
      // Authorize before parsing or validating potentially sensitive JSON.
      .onRequest(({ request, status }) => {
        if (request.headers.get("authorization") !== "Bearer " + token) return status(401, null);
        if (request.method === "POST" && request.headers.get("content-type") !== "application/json")
          return status(415, null);
      })
      // Never echo a rejected payload, schema details or Redis exceptions.
      .onError(({ code, status }) => {
        if (code === "VALIDATION" || code === "PARSE") return status(400, null);
        if (code === "NOT_FOUND") return status(404, null);
        return status(503, null);
      })
      .get(
        "/snapshot",
        async ({ query, status }) => {
          if (!store.registry[query.queue]) return status(400, null);
          if (requests >= 3) return status(429, null);
          requests++;
          try {
            const data = await inspect(store, session.payloads, query);
            return { ...data, ...session, database, transport, redisUri };
          } finally {
            requests--;
          }
        },
        { query: snapshotQuery },
      )
      .post(
        "/actions",
        async ({ body, status }) => {
          if (!session.actions) return status(405, null);
          if (writing) return status(429, null);
          writing = true;
          try {
            const result = await changeJob(store, session.payloads, body);
            return typeof result === "number" ? status(result, null) : result;
          } finally {
            writing = false;
          }
        },
        { body: actionBody },
      )
  );
}

export type App = ReturnType<typeof dashboardApp>;
