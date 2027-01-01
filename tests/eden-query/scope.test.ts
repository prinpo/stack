import { treaty } from "@prinpo/stack/client";
import {
  type InfiniteData,
  createApiClient,
  createEdenOptionsProxy,
  edenScopeKey,
  scopeEden,
  skipToken,
} from "@prinpo/stack/query";
import { Elysia, t } from "@prinpo/stack/server";
import { expect, expectTypeOf, test } from "vite-plus/test";

test("prefetch, switch accounts and invalidate only one scoped route through the public factory", async () => {
  let user = "ada";
  const urls: string[] = [];
  const app = new Elysia().get(
    "/api/scope/:id",
    ({ request, params }) => {
      urls.push(request.url);
      return { user, id: params.id };
    },
    { query: t.Object({ cursor: t.Optional(t.Numeric()), search: t.String() }) },
  );
  const { eden, queryClient } = createApiClient<typeof app>("http://localhost", {
    prefix: "/api",
    treaty: {
      fetcher: Object.assign(
        async (input: RequestInfo | URL, init?: RequestInit) =>
          app.handle(new Request(input, init)),
        { preconnect() {} },
      ),
    },
    query: { defaultOptions: { queries: { retry: false, staleTime: Infinity } } },
  });
  const scope = { user, permissions: ["read"] };
  const ada = scopeEden(eden, scope);
  expectTypeOf(ada).toEqualTypeOf<typeof eden>();
  const input = { search: "x" };
  const route = ada.scope({ id: "1" }).get;
  const opts = route.queryOptions(input);
  const pages = route.infiniteQueryOptions(input, {
    initialCursor: 3,
    getNextPageParam: () => undefined,
  });
  try {
    await queryClient.prefetchQuery(opts);
    await queryClient.prefetchInfiniteQuery(pages);
    expect(urls).toEqual([
      "http://localhost/api/scope/1?search=x",
      "http://localhost/api/scope/1?search=x&cursor=3",
    ]);
    scope.permissions.push("write");
    const more = scopeEden(eden, scope).scope({ id: "1" }).get;
    const same = scopeEden(eden, { permissions: ["read"], user }).scope({ id: "1" }).get;
    expect(ada.scope({ id: "1" }).get.queryKey(input)).toEqual(same.queryKey(input));
    expect(opts.queryKey).toEqual(same.queryKey(input));
    expect(pages.queryKey).toEqual(same.infiniteQueryKey(input, { initialCursor: 3 }));
    expect(route.queryOptions(skipToken).queryKey[1]).toMatchObject({
      scope: edenScopeKey({ user, permissions: ["read"] }),
    });
    expectTypeOf(queryClient.getQueryData(opts.queryKey)).toEqualTypeOf<
      { user: string; id: string } | undefined
    >();
    expectTypeOf(queryClient.getQueryData(pages.queryKey)).toEqualTypeOf<
      InfiniteData<{ user: string; id: string }, number> | undefined
    >();
    expect(queryClient.getQueryData(same.queryKey(input))).toEqual({ user: "ada", id: "1" });
    expect(queryClient.getQueryData(pages.queryKey)?.pages).toEqual([{ user: "ada", id: "1" }]);

    user = "bob";
    const bob = scopeEden(ada, { user, permissions: ["read"] }).scope({ id: "1" }).get;
    expect(queryClient.getQueryData(bob.queryKey(input))).toBeUndefined();
    expect(await queryClient.fetchQuery(bob.queryOptions(input))).toEqual({ user: "bob", id: "1" });
    const cache = queryClient.getQueryCache();
    for (const other of [
      more,
      scopeEden(eden, { user: "ada", permissions: ["read"], org: 1 }).scope({ id: "1" }).get,
      eden.scope({ id: "1" }).get,
    ]) {
      queryClient.setQueryData(other.queryKey(input), { user: "other", id: "1" });
      queryClient.setQueryData(other.infiniteQueryKey(input, { initialCursor: 3 }), {
        pages: [],
        pageParams: [],
      });
    }
    const plain = eden.scope({ id: "1" }).get;
    expect(cache.findAll(plain.queryFilter())).toHaveLength(2);
    expect(cache.findAll(plain.infiniteQueryFilter())).toHaveLength(1);
    expect(cache.findAll(route.queryFilter())).toHaveLength(2);
    expect(cache.findAll(route.queryFilter(input, { exact: true }))).toHaveLength(1);
    expect(cache.findAll(route.infiniteQueryFilter(input, { initialCursor: 3 }))).toHaveLength(1);
    await queryClient.invalidateQueries(route.infiniteQueryFilter());
    expect(
      cache
        .findAll()
        .filter((q) => q.state.isInvalidated)
        .map((q) => q.queryKey),
    ).toEqual([pages.queryKey]);
    await queryClient.invalidateQueries(route.queryFilter());
    expect(
      cache
        .findAll()
        .filter((q) => q.state.isInvalidated)
        .map((q) => q.queryKey),
    ).toEqual([opts.queryKey, pages.queryKey]);
    expect(queryClient.getQueryData(bob.queryKey(input))).toEqual({ user: "bob", id: "1" });
  } finally {
    queryClient.clear();
  }
});

test("factory scopes and branch scopes agree and reject lossy identities", () => {
  const app = new Elysia().get("/scope", () => "ok");
  const client = treaty(app);
  const scope = { org: { id: 5, enabled: true } };
  const proxy = createEdenOptionsProxy<typeof app>({ client, scope });
  const plain = createEdenOptionsProxy<typeof app>({ client });
  expect(proxy.scope.get.queryKey()).toEqual(
    scopeEden(plain.scope, { org: { enabled: true, id: 5 } }).get.queryKey(),
  );
  expect(proxy.scope.get.queryKey()).not.toEqual(plain.scope.get.queryKey());
  expect(() => scopeEden(plain, { id: Number.NaN })).toThrow(TypeError);
  // @ts-expect-error Functions cannot identify cache entries.
  expect(() => scopeEden(plain, { id: () => 1 })).toThrow(TypeError);
});
