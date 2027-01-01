import assert from "node:assert/strict";
import { join } from "node:path";
import { type Browser, chromium } from "playwright-core";

import { freePort } from "../packages/stack/tests/test-utils/port";

const site = join(import.meta.dirname, "../apps/site");
const origin = "https://stack.example.test";

async function crawl(browser: Browser, base: string, stable: boolean) {
  const { guides } = (await Bun.file(join(site, "src/.content/catalog.json")).json()) as {
    guides: { path: string; raw: string; title: string }[];
  };
  const get = async (path: string) => {
    const response = await fetch(base + path, { redirect: "error" });
    assert.equal(response.status, 200, path);
    return response.text();
  };
  const sitemap = await get("/sitemap.xml");
  const llms = await get("/llms.txt");
  const paths = ["/", ...guides.map((g) => g.path)];
  const robots = await get("/robots.txt");
  assert.equal(robots.includes("Sitemap: " + origin + "/sitemap.xml"), stable);
  assert.equal((await fetch(base + "/docs/missing")).status, 404);
  const page = await browser.newPage({
    javaScriptEnabled: false,
    viewport: { width: 390, height: 844 },
  });
  const advertised = await page.evaluate((xml) => {
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    if (doc.querySelector("parsererror")) throw new Error("Invalid sitemap");
    return Array.from(doc.querySelectorAll("url > loc"), (node) => node.textContent);
  }, sitemap);
  assert.deepEqual(advertised.sort(), paths.map((p) => origin + p).sort());
  const ids = new Map<string, Set<string>>();
  const links = new Map<string, string>();
  for (const path of paths) {
    const response = await page.goto(base + path);
    assert.equal(response?.status(), 200, path);
    assert.equal(page.url(), base + path);
    assert.equal(await page.locator("main h1").count(), 1, path);
    assert.ok((await page.locator("main h1").innerText()).trim(), path);
    assert.equal(
      await page.locator('head link[rel="canonical"]').getAttribute("href"),
      origin + path,
    );
    assert.equal(
      await page.locator('head meta[property="og:url"]').getAttribute("content"),
      origin + path,
    );
    assert.ok(await page.locator('head meta[name="description"]').getAttribute("content"), path);
    assert.equal(
      await page.locator('head meta[name="robots"][content="noindex"]').count(),
      stable ? 0 : 1,
      path,
    );
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      "Horizontal overflow on " + path,
    );
    const anchors = await page.evaluate(() => ({
      ids: Array.from(document.querySelectorAll("[id]"), (element) => element.id),
      links: Array.from(document.links, (link) => link.href),
    }));
    ids.set(path, new Set(anchors.ids));
    for (const href of anchors.links) links.set(href, path);
    const guide = guides.find((g) => g.path === path);
    if (!guide) continue;
    assert.equal(await page.title(), guide.title + " · Stack");
    assert.equal(
      await page.locator('link[rel="alternate"][type="text/markdown"]').getAttribute("href"),
      guide.raw,
    );
    assert.ok(llms.includes("(" + origin + guide.raw + ")"), guide.raw);
    assert.equal(
      await get(guide.raw),
      await Bun.file(join(site, "src/public", guide.raw)).text(),
      guide.raw,
    );
  }
  for (const [href, source] of links) {
    const url = new URL(href);
    if (url.origin !== base) continue;
    if (url.pathname === "/llms.txt" || guides.some((guide) => guide.raw === url.pathname))
      continue;
    const target = ids.get(url.pathname);
    assert.ok(target, "Unknown link on " + source + ": " + href);
    if (url.hash)
      assert.ok(
        target.has(decodeURIComponent(url.hash.slice(1))),
        "Missing fragment on " + source + ": " + href,
      );
  }
  await page.close();
  console.log(
    "Verified",
    paths.length,
    "HTML pages without JavaScript and",
    guides.length,
    "Markdown sources",
  );
}

async function interact(browser: Browser, base: string) {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.setDefaultTimeout(7500);
  await page.goto(base + "/");
  await page.locator("main input").fill("stack smoke");
  await page.getByRole("button", { name: "Run job" }).click();
  await page.locator(".result code").filter({ hasText: "STACK SMOKE" }).waitFor();
  await page.evaluate(() => (document.body.dataset.navigation = "preserved"));
  await page.getByRole("button", { name: /Copy bunx/ }).click();
  await page.getByText("Copied", { exact: true }).waitFor();
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("Jobs dashboard");
  await page.getByRole("option").first().filter({ hasText: "Jobs dashboard" }).waitFor();
  await page.keyboard.press("Enter");
  await page.waitForURL("**/docs/jobs-dashboard");
  await page
    .locator('head link[rel="canonical"][href="' + origin + '/docs/jobs-dashboard"]')
    .waitFor({ state: "attached" });
  assert.equal(await page.locator("body").getAttribute("data-navigation"), "preserved");
  await page.goBack();
  await page.waitForURL(base + "/");
  await page.goForward();
  await page.waitForURL("**/docs/jobs-dashboard");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole("button", { name: "Guides" }).click();
  await page.getByRole("dialog").getByRole("link", { name: "CLI", exact: true }).click();
  await page.waitForURL("**/docs/cli");
  await page.locator("article h1").waitFor();
  assert.deepEqual(errors, []);
  await page.close();
}

async function check(browser: Browser, edition: string) {
  const env = { ...process.env, SITE_EDITION: edition, SITE_ORIGIN: origin };
  const command = Bun.$.cwd(site).env(env);
  await command`bun run check`;
  await command`bun run test`;
  await command`bun run build`;
  const port = await freePort();
  const base = "http://127.0.0.1:" + port;
  const server = Bun.spawn(
    ["bun", "--no-env-file", join(site, "../../node_modules/.bin/stack"), "start"],
    {
      cwd: site,
      env: { ...env, HOST: "127.0.0.1", PORT: String(port) },
      stdout: "inherit",
      stderr: "inherit",
    },
  );
  try {
    const deadline = Date.now() + 10000;
    while (!(await fetch(base, { method: "HEAD" }).catch(() => null))?.ok) {
      if (server.exitCode !== null || Date.now() > deadline)
        throw new Error("Stack site did not start");
      await Bun.sleep(100);
    }
    await crawl(browser, base, edition === "stable");
    await interact(browser, base);
    console.log(edition, "hydration, demo, search and mobile navigation passed");
  } finally {
    server.kill();
    await server.exited;
  }
}

await Bun.$`bun install --frozen-lockfile --ignore-scripts --omit peer`.cwd(join(site, "release"));
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium",
});
try {
  for (const edition of ["stable", "preview"]) await check(browser, edition);
} finally {
  await browser.close();
}
