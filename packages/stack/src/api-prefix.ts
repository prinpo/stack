export function apiPrefix(value = "/api") {
  const prefix = value.replace(/\/+$/, "");
  if (!prefix.startsWith("/") || /[?#\s]/.test(prefix)) {
    throw new Error(
      "The API prefix must start with /, contain no query or fragment, and reserve a non-root path.",
    );
  }
  return prefix;
}

export function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Vite tests the raw request URL, including its query string, against the proxy key. */
export function apiProxyPattern(prefix?: string, routes: readonly string[] = []) {
  const namespace = (path: string) => `${escapeRegExp(path)}(?:/|\\?|$)`;
  const patterns = [namespace(apiPrefix(prefix))];
  for (const route of routes) {
    const wildcard = route.endsWith("/*");
    const path = wildcard ? route.slice(0, -2) : route;
    if (
      !path.startsWith("/") ||
      path === "/" ||
      /[?#*\\\s]|\/\/|\/\.{1,2}(?:\/|$)/.test(path) ||
      (wildcard && path.endsWith("/"))
    )
      throw new Error(
        `Invalid api.routes entry ${JSON.stringify(route)}. Use an exact path like /login or a namespace like /internal/*.`,
      );
    patterns.push(wildcard ? namespace(path) : `${escapeRegExp(path)}(?:\\?|$)`);
  }
  return patterns.length === 1 ? `^${patterns[0]}` : `^(?:${patterns.join("|")})`;
}
