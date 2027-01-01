import { createMemoryHistory } from "@prinpo/stack/react";
import { readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { findSections } from "../src/lib/search";
import { compile, digest, readSources, release } from "./content";

const workspace = readSources();
const { sources } = workspace;
const preview = compile(workspace);
const published = readSources("stable");
const stable = compile(published, "https://example.test");
const useStable = process.env.SITE_EDITION === "stable";
const active = useStable ? stable : preview;
const activeSources = useStable ? published.sources : sources;

function changeOverview(transform: (body: string) => string) {
  const changed = new Map(sources);
  changed.set("README.md", transform(sources.get("README.md")!));
  return { ...workspace, sources: changed };
}

describe("Stack documentation", () => {
  it("binds every guide and article title to one static route, with isolated histories", async () => {
    const { default: inventory } = await import("../src/prerender");
    const { getRouter } = await import("../src/site");
    const paths = ["/", "/docs", ...inventory.paths.map((entry) => "/docs/" + entry.params._splat)];
    expect(paths).toEqual(["/", ...active.guides.map((g) => g.path)]);
    expect(new Set(paths).size).toBe(activeSources.size + 1);
    const routers = await Promise.all(
      paths.map(async (path) => {
        const router = getRouter();
        router.update({ history: createMemoryHistory({ initialEntries: [path] }) });
        await router.load();
        return router;
      }),
    );
    for (const [index, router] of routers.entries()) {
      const match = router.state.matches.at(-1)!;
      expect(router.state.location.pathname).toBe(paths[index]);
      expect(match.status).toBe("success");
      const noindex = { name: "robots", content: "noindex" };
      if (useStable) expect(match.meta).not.toContainEqual(noindex);
      else expect(match.meta).toContainEqual(noindex);
      if (index)
        expect(match.meta).toContainEqual({ title: active.guides[index - 1].title + " · Stack" });
    }
  });
  it("keeps the original Markdown tree and resolves GFM, references and nested README links", () => {
    expect(preview.guides).toHaveLength(sources.size);
    for (const guide of preview.guides) {
      expect(sources.has(guide.raw.slice(6))).toBe(true);
      expect(preview.llms).toContain("(" + guide.raw + ")");
    }
    const overview = JSON.stringify(preview.articles.get("/docs"));
    expect(overview).toContain('"tag":"table"');
    expect(overview).toContain('"/docs/upgrades"');
    expect(overview).toContain('"/docs/auth#development-login-for-agents-and-e2e-tests"');
    expect(JSON.stringify(preview.articles.get("/docs/frontend"))).toContain("hljs-keyword");
    expect(preview.articles.has("/docs/upgrades/0-2-0")).toBe(true);
    expect(preview.guides.every((g) => !g.path.includes("."))).toBe(true);
  });
  it("rejects a broken reference-style fragment, a missing related guide and unsafe destinations", () => {
    for (const changed of [
      changeOverview((body) =>
        body.replace("[dev-login]: auth.md#", "[dev-login]: auth.md#invalid-"),
      ),
      changeOverview((body) => body.replace("links: [capabilities.md", "links: [missing.md")),
      changeOverview((body) => body + "\n[Bad](javascript:alert(1))\n"),
    ])
      expect(() => compile(changed)).toThrow(/Broken link/);
  });
  it("drops raw HTML and generates unique heading IDs", () => {
    const changed = changeOverview(
      (body) => body + "\n<script>alert(123)</script>\n\n## Read by task\n",
    );
    const page = compile(changed).articles.get("/docs");
    expect(JSON.stringify(page)).not.toContain("alert(123)");
    expect(page?.headings.at(-1)?.id).toBe("read-by-task-1");
  });
  it("publishes the selected Markdown files without any stale files from the other edition", () => {
    const directory = join(import.meta.dirname, "../src/public/docs");
    const files = readdirSync(directory, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".md"))
      .map((name) => name.split(sep).join("/"));
    expect(files.sort()).toEqual([...activeSources.keys()].sort());
    for (const [file, text] of activeSources)
      expect(readFileSync(join(directory, file), "utf8")).toBe(text);
  });
  it("pins the published version and digest independently of the working preview", () => {
    expect(preview.edition).toContain("preview");
    expect(published.version).toBe(release.version);
    expect(digest(published.sources)).toBe(release.sha256);
    expect(stable.edition).toBe("v" + release.version);
    expect(stable.llms).toContain("(https://example.test/docs/README.md)");
    const changed = new Map(published.sources);
    changed.set("README.md", changed.get("README.md")! + "\n");
    for (const input of [
      { ...published, sources: changed },
      { ...published, version: "0.0.0" },
    ])
      expect(() => compile(input, "https://example.test")).toThrow(/pinned release/);
  });
  it("requires a stable origin and rejects malformed origins and unknown editions", () => {
    expect(() => readSources("stabel")).toThrow(/SITE_EDITION/);
    expect(() => compile(published)).toThrow(/SITE_ORIGIN/);
    for (const origin of [
      "https://example.test/",
      "https://example.test/wrong",
      "https://",
      "ftp://example.test",
    ])
      expect(() => compile(workspace, origin)).toThrow(/SITE_ORIGIN/);
  });
  it("includes the static pages guide only when present and rejects unknown guides", () => {
    expect(preview.guides.find((guide) => guide.path === "/docs/static-pages")).toMatchObject({
      group: "Build",
      raw: "/docs/static-pages.md",
    });
    expect(preview.llms).toContain("(/docs/static-pages.md)");
    expect(stable.articles.has("/docs/static-pages")).toBe(
      published.sources.has("static-pages.md"),
    );
    const added = new Map(sources);
    added.set("unlisted.md", sources.get("frontend.md")!);
    expect(() => compile({ ...workspace, sources: added })).toThrow(
      "Unlisted guides: /docs/unlisted",
    );
  });
  it("searches headings, guide labels and code", () => {
    expect(findSections(preview.search, "development login")[0].heading).toBe("Development login");
    expect(findSections(preview.search, "Frontend")[0].path).toBe("/docs/frontend");
    expect(findSections(active.search, "Jobs dashboard")[0].path).toBe("/docs/jobs-dashboard");
    expect(
      findSections(preview.search, "createRootAndRender").some(
        (hit) => hit.path === "/docs/frontend#browser-entry-and-mounting",
      ),
    ).toBe(true);
    expect(findSections(preview.search, "_nonexistent_search_")).toEqual([]);
  });
});
