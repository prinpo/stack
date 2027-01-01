import type { AuthContext } from "better-auth";
import type { TestCookie } from "better-auth/plugins";

import { testUtils } from "better-auth/plugins";
import { hkdfSync, randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { resolve } from "node:path";

import type { DevAuthIdentities } from "../auth";

import { isDevelopmentRuntime } from "../browser-log/state";
import { devAuthFile, loginSocket } from "./dev-socket";
import { devAuth } from "./startup";

type Tickets = Map<string, { cookies: TestCookie[]; origin: string; expires: number }>;

const lifetime = 60_000;
const path = "/api/__stack/login";
const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer" };

// A fragment stays out of proxy/request logs. Remove it before sending the single-use ticket.
const page = `<!doctype html><meta charset="utf-8"><title>Stack login</title>
<body>Signing in…<script>
const ticket = location.hash.slice(1);
history.replaceState(null, "", location.pathname);
fetch(location.pathname, {method: "POST", headers: {Authorization: "Bearer " + ticket}})
  .then(response => {
    if (!response.ok) throw Error();
    location.replace("/");
  }).catch(() => document.body.textContent = "Login failed. Run stack auth login again.");
</script>`;

function sessionCookie(cookie: TestCookie) {
  return new Bun.Cookie(cookie.name, cookie.value, {
    path: cookie.path,
    httpOnly: cookie.httpOnly,
    secure: cookie.secure,
    sameSite: cookie.sameSite?.toLowerCase() as Bun.CookieSameSite,
    expires: cookie.expires === undefined ? undefined : new Date(cookie.expires * 1000),
  }).toString();
}

function localOrigin(baseURL: string) {
  const url = URL.parse(baseURL);
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
      !url.hostname.endsWith(".localhost"))
  )
    throw new Error("Development login requires a local Better Auth baseURL.");
  return url.origin;
}

// Keep native cookie signing and refresh in the same development-only scope.
// Leave Better Auth's encryption keyring and the application's configuration untouched.
const scoped = new WeakSet<AuthContext>();
function scopeSigningKey(context: Pick<AuthContext, "options">) {
  const ctx = context as AuthContext;
  if (!scoped.has(ctx)) {
    ctx.secret = Buffer.from(
      hkdfSync("sha256", ctx.secret, "", "prinpo.stack.auth.dev.v1", 32),
    ).toString("base64url");
    scoped.add(ctx);
  }
  return ctx;
}

function serveLogin(context: Promise<AuthContext>, tickets: Tickets) {
  const unix = loginSocket();
  // Bun's watcher may leave a socket file behind after a restart.
  const lock = Bun.listen({ unix: "\0" + unix, socket: { data() {} } });
  rmSync(unix, { force: true });
  const server = Bun.serve({
    unix,
    development: false,
    async fetch(request) {
      const { identity, playwright } = (await request.json()) as {
        identity: string;
        playwright: boolean;
      };
      const ctx = await context;
      const origin = localOrigin(ctx.baseURL);
      const { default: identities } = (await import(resolve(devAuthFile))) as {
        default: DevAuthIdentities;
      };
      if (!identities || !Object.hasOwn(identities, identity))
        return new Response(`Unknown identity. Check ${devAuthFile}.`, { status: 400 });
      // Bind native helpers to the running adapter without installing a plugin on the public handler.
      const { test } = testUtils().init(ctx).context;
      const selected = identities[identity];
      const options = typeof selected === "function" ? await selected(test) : selected;
      const { cookies } = await test.login(options);
      if (playwright) return Response.json({ cookies, origins: [] });
      const ticket = randomBytes(32).toString("base64url");
      tickets.set(ticket, { cookies, origin, expires: Date.now() + lifetime });
      setTimeout(() => tickets.delete(ticket), lifetime).unref();
      return new Response(`${origin}${path}#${ticket}`);
    },
    error(error) {
      return new Response(error.message, { status: 400 });
    },
  });
  server.unref();
  lock.unref();
  return () => {
    tickets.clear();
    void server.stop(true);
    lock.stop(true);
  };
}

devAuth.mount = (routes, context) => {
  if (!isDevelopmentRuntime() || !["development", "test"].includes(process.env.APP_ENV ?? ""))
    return;
  const tickets: Tickets = new Map();
  let stop: (() => void) | undefined;
  routes.onStart(() => {
    stop = serveLogin(context.then(scopeSigningKey), tickets);
  });
  routes.onStop(() => stop?.());
  routes.get(
    path,
    () =>
      new Response(page, {
        headers: {
          ...headers,
          "content-type": "text/html; charset=utf-8",
          "content-security-policy":
            "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
        },
      }),
  );
  routes.post(path, ({ request }) => {
    const ticket = request.headers.get("authorization")?.match(/^Bearer ([\w-]+)$/)?.[1];
    const login = ticket && tickets.get(ticket);
    if (!login || login.expires <= Date.now() || request.headers.get("origin") !== login.origin)
      return new Response(null, { status: 403, headers });
    tickets.delete(ticket);
    const result = new Headers(headers);
    for (const cookie of login.cookies) result.append("set-cookie", sessionCookie(cookie));
    return new Response(null, { status: 204, headers: result });
  });
};
