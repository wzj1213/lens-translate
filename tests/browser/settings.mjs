import assert from "node:assert/strict";
import { until } from "./fixtures.mjs";

export async function options({ browser, base, get, origin, requests, set }) {
  const open = async () => {
    const page = await browser.newPage();
    await page.goto(base + "/options.html");
    await until(async () => (await page.inputValue("#model")) === "test");
    return page;
  };
  const page = await open();
  const other = await open();
  await page.selectOption("#provider", "ollama");
  assert.equal(await page.inputValue("#endpoint"), "http://localhost:11434/v1");
  await page.fill("#endpoint", origin + "/v1");
  await page.click("#loadModels");
  await page.selectOption("#modelChoices", "local-b");
  assert.equal(await page.inputValue("#model"), "local-b");
  await page.click("#testButton");
  await page.locator('#status[data-tone="success"]').waitFor();
  assert.equal(requests.length, 1);
  await set({ targetLang: "日本語" });
  await page.click("#saveButton");
  await until(async () => (await get()).model === "local-b");
  assert.equal((await get()).targetLang, "日本語");

  await Promise.all([page, other].map(async (tab, index) => {
    await tab.click('[data-target="sites"]');
    await tab.fill("#ruleHost", index ? "news.test" : "https://docs.test:8010/name?q=1");
    await tab.selectOption("#ruleMode", index ? "never" : "always");
    await tab.press("#ruleHost", "Enter");
  }));
  await until(async () => (await get()).siteRules?.length === 2);
  assert.deepEqual((await get()).siteRules, [{ host: "docs.test", mode: "always" }, { host: "news.test", mode: "never" }]);
  await page.fill("#siteFilter", "docs");
  await page.locator(".site-rule").first().waitFor();
  assert.equal(await page.locator(".site-rule .host").allTextContents().then(rows => rows.join("")), "docs.test");
  await page.setViewportSize({ width: 360, height: 840 });
  for (const name of ["access", "translate", "sites", "data", "help"]) {
    await page.locator('[data-target="' + name + '"]').click();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
  }
  assert.match(await page.locator("#helpGuide").getAttribute("href"), /\/README(\.en)?\.md$/);
  await page.click('[data-jump="access"]');
  assert.ok(await page.locator("#engine").isVisible());
  assert.ok(await page.locator('[data-target="access"]').evaluate(node => document.activeElement === node));
  await page.click('[data-target="data"]');
  await page.setInputFiles("#importFile", { name: "settings.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ engine: "chrome", endpoint: "https://example.org", apiKey: "dummy-value" })) });
  await page.locator("#backupPreview").waitFor();
  assert.doesNotMatch(await page.locator("#backupPreview").textContent(), /dummy-value/);
  await page.click("#cancelImport");
  assert.equal((await get()).engine, "model");
}

export async function popup({ browser, article, get, base }) {
  const target = await article("<p>Reading today.</p>");
  // Host the real popup in a tab. The host tab itself must not become the
  // reading target simply because Playwright has brought it to the foreground.
  const page = await browser.newPage();
  await page.addInitScript(url => {
    const query = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = async options => options.active ? (await query({})).filter(tab => tab.url === url) : query(options);
  }, target.url());
  await page.setViewportSize({ width: 358, height: 600 });
  await page.goto(base + "/popup.html");
  const opened = browser.waitForEvent("page");
  await page.selectOption("#targetLang", { value: "" });
  const preferences = await opened;
  await preferences.waitForFunction(() => document.activeElement.id === "targetLang");
  assert.equal(await preferences.inputValue("#targetLang"), "简体中文");
  await preferences.fill("#targetLang", "pt-BR");
  await preferences.click("#saveButton");
  await until(async () => (await get()).targetLang === "pt-BR");
  await preferences.close();
  await page.reload();
  await until(async () => await page.inputValue("#targetLang") === "pt-BR");
  await page.selectOption("#targetLang", "日本語");
  await until(async () => (await get()).targetLang === "日本語");
  await page.click("[data-selection-mode=manual]");
  await page.locator("#showSelectionToolbar").waitFor();
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= 358 && document.body.scrollHeight <= 600));
  await page.click("#translatePage");
  await target.locator('[data-lens-ui=tr][lang=ja]:not(.lens-pending)').waitFor();
}
