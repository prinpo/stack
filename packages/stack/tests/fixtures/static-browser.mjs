import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ executablePath: process.argv[2] });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.route("**/favicon.ico", (route) => route.fulfill({ status: 204 }));
  await page.goto(process.argv[3] + "?tracking=1");
  await page.waitForSelector('body[data-ready="start"]', { timeout: 5000 });
  assert.equal(
    await page.locator("main").getAttribute("id"),
    await page.locator("body").getAttribute("data-id"),
  );
  assert.equal(await page.locator("p").innerText(), "server");
  assert.equal(await page.evaluate(() => window.injected), undefined);
  await page.evaluate(() => {
    window.sameDocument = true;
  });
  await page.getByText("Home", { exact: true }).click();
  await page.waitForSelector("text=Upgrade guide", { timeout: 5000 });
  assert.equal(await page.title(), "Guides");
  assert.equal(
    await page.locator('link[rel="canonical"]').getAttribute("href"),
    "https://docs.example.org/",
  );
  await page.getByText("Upgrade guide").click();
  await page.waitForSelector("text=browser", { timeout: 5000 });
  assert.equal(await page.evaluate(() => window.sameDocument), true);
  assert.equal(
    await page.locator('meta[property="og:url"]').getAttribute("content"),
    "https://docs.example.org/docs/upgrades/0.2.0",
  );
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
