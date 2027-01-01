import { Elysia } from "elysia";

import type { DashboardStore } from "./store";

import { inspect } from "./inspect";
import { type Action, actionBody, snapshotQuery } from "./validation";

type Session = {
  profile: string;
  remote: boolean;
  payloads: boolean;
  actions: boolean;
};

function snapshotApp(
  store: DashboardStore,
  session: Session,
  authorize?: (request: Request) => 401 | 415 | undefined,
) {
  const { database, transport, redisUri } = store.target;
  const scope = Bun.SHA256.hash(
    JSON.stringify([redisUri, store.prefix, store.registry.map((q) => [q.name, q.telemetry])]),
    "hex",
  );
  let requests = 0;

  return (
    new Elysia({ strictPath: true })
      // Authorize before parsing or validating potentially sensitive JSON.
      .onRequest(({ request, status }) => {
        const denied = authorize?.(request);
        if (denied) return status(denied, null);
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
          if (query.scope && query.scope !== scope) return status(409, null);
          if (!store.registry[query.queue]) return status(400, null);
          if (query.holds && store.registry[query.queue].telemetry !== "stack")
            return status(400, null);
          if (requests >= 3) return status(429, null);
          requests++;
          try {
            const data = await inspect(store, session.payloads, query);
            return { ...data, ...session, scope, database, transport, redisUri };
          } finally {
            requests--;
          }
        },
        { query: snapshotQuery },
      )
  );
}

export function serviceApp(store: DashboardStore, remote: boolean) {
  return snapshotApp(store, { profile: "BullMQ", remote, actions: false, payloads: false });
}

export function cliApp(
  store: DashboardStore,
  token: string,
  session: Session,
  change: (body: Action) => Promise<{ id: string } | 400 | 403 | 409 | 413 | 422>,
) {
  let writing = false;
  return snapshotApp(store, session, (request) => {
    if (request.headers.get("authorization") !== "Bearer " + token) return 401;
    if (request.method === "POST" && request.headers.get("content-type") !== "application/json")
      return 415;
  }).post(
    "/actions",
    async ({ body, status }) => {
      if (!session.actions) return status(405, null);
      if (writing) return status(429, null);
      writing = true;
      try {
        const result = await change(body);
        return typeof result === "number" ? status(result, null) : result;
      } finally {
        writing = false;
      }
    },
    { body: actionBody },
  );
}

export type App = ReturnType<typeof cliApp>;
