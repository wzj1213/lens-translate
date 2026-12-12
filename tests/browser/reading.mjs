import assert from "node:assert/strict";
import { until } from "./fixtures.mjs";

const rows = count => Array.from({ length: count }, (_, index) => "<p>The sky above the sea, page " + index + ".</p>").join("");
const translation = '[data-lens-ui="tr"]:not(.lens-pending)';

export async function longPage({ article, command, requests }) {
  const page = await article("<p>这里是中文。</p>".repeat(60) + rows(1300));
  await command(page, "TRANSLATE_PAGE");
  await until(async () => !(await command(page, "GET_STATUS")).busy, 30000);
  assert.equal(await page.locator(translation).count(), 1300);
  const sent = requests.flatMap(({ payload }) => payload.items.map(row => row.text));
  assert.equal(sent.length, 1300);
  assert.equal(new Set(sent).size, 1300);
  assert.ok(sent.every(text => text.startsWith("The sky")));
  await command(page, "RESTORE_ORIGINAL");
  assert.equal(await page.locator("[data-lens]").count(), 0);
}

export async function recovery({ article, command, requests, set }) {
  await set({ maxConcurrency: 1 });
  const page = await article("<p>Service denied on this page.</p>" + rows(169));
  await command(page, "TRANSLATE_PAGE");
  await until(async () => (await command(page, "GET_STATUS")).failed === 170);
  assert.equal(requests.length, 1);
  assert.match(await page.locator(".lens-error").first().getAttribute("title"), /403/);
  assert.doesNotMatch(await page.content(), /private-diagnostics/);
  await command(page, "RETRY_FAILED");
  await until(async () => (await command(page, "GET_STATUS")).translated === 170);
  assert.equal(await page.locator(".lens-error, .lens-pending").count(), 0);
}

export async function dynamic({ article, command, requests, set }) {
  const page = await article("<p>First sentence.</p><div style='height:3500px'></div><p>Offscreen sentence.</p>");
  const first = page.locator("p").first();
  await set({ autoTranslateEnabled: true, displayMode: "replace" });
  await first.locator(translation).waitFor();
  assert.equal(requests.length, 1);
  await first.evaluate(node => { node.firstChild.data = "New sentence."; });
  await until(async () => await first.innerText() === "OK New sentence.");
  await command(page, "RESTORE_ORIGINAL");
  assert.equal((await command(page, "GET_STATUS")).autoPaused, true);
  assert.equal(await first.innerText(), "New sentence.");
  await command(page, "RESUME_AUTO");
  await first.locator(translation).waitFor();
  const last = page.locator("p").last();
  await last.scrollIntoViewIfNeeded();
  await last.locator(translation).waitFor();
  await set({ targetLang: "日本語" });
  await last.locator(translation + "[lang=ja]").waitFor();
  assert.equal(await first.innerText(), "New sentence.");
  await command(page, "STOP_TRANSLATION");
  assert.equal((await command(page, "GET_STATUS")).autoPaused, true);
}

export async function navigation({ article, command, requests, set }) {
  await set({ maxConcurrency: 1 });
  const page = await article("<p>Slow response</p>" + rows(130));
  const status = () => command(page, "GET_STATUS");
  await command(page, "TRANSLATE_PAGE");
  await until(() => requests.length === 1);
  await page.evaluate(() => {
    history.pushState({}, "", "/second");
    document.querySelector("article").innerHTML = "<p>Under the stars.</p>";
  });
  await until(async () => !(await status()).busy);
  assert.equal(requests.length, 1, "do not drain the queue for the previous article");
  assert.equal((await status()).pending, 0);
  await set({ autoTranslateEnabled: true });
  const translated = page.locator(translation);
  await translated.waitFor();
  assert.equal(await translated.innerText(), "OK Under the stars.");
  await page.evaluate(() => {
    history.replaceState({}, "", "?time=15");
    history.pushState({}, "", "#chapter");
  });
  assert.equal((await status()).translated, 1);
  await page.evaluate(() => {
    history.pushState({}, "", "#/book/three");
    document.querySelector("article").innerHTML = "<p>The morning sun.</p>";
  });
  await translated.waitFor();
  assert.equal(await translated.innerText(), "OK The morning sun.");
  assert.equal(requests.length, 3);
}

export async function writing({ article, command, requests, set }) {
  const page = await article('<p>On the <b>bank</b> of the river<span style="display:none">secret</span>.</p>' +
    '<textarea></textarea><div contenteditable="true"><em>First</em> <b>Second</b></div>');
  await page.locator("p").hover();
  await page.keyboard.press("Alt");
  await page.locator(translation).waitFor();
  await page.locator("p").hover();
  await page.keyboard.press("Alt");
  await page.locator(translation).waitFor({ state: "detached" });
  const selectWord = async () => {
    await page.locator("p b").dblclick();
    await page.locator(".lens-selbar-btn").click();
    await page.locator(".lens-panel-result:not(.is-loading)").waitFor();
    await page.keyboard.press("Escape");
  };
  await selectWord();
  assert.equal(requests.at(-1).payload.sentence, "On the bank of the river");
  await set({ includeContext: false });
  await command(page, "REFRESH_SETTINGS");
  await selectWord();
  assert.equal(requests.at(-1).text.trim(), "bank");
  assert.doesNotMatch(requests.at(-1).raw, /river|page title|secret/);

  const field = page.locator("textarea");
  await field.fill("First line.\n\nSecond line.");
  await command(page, "TRANSLATE_INPUT");
  await until(async () => (await field.inputValue()).startsWith("OK "));
  await page.keyboard.press("Escape");
  assert.equal(await field.inputValue(), "First line.\n\nSecond line.");
  await field.fill("Slow response");
  await command(page, "TRANSLATE_INPUT");
  await until(() => requests.at(-1).text === "Slow response");
  await field.fill("Keep this edit.");
  const editor = page.locator("[contenteditable]");
  await editor.click();
  await command(page, "TRANSLATE_INPUT");
  await until(async () => await editor.innerText() === "OK First Second");
  await page.keyboard.press("Escape");
  assert.equal(await editor.innerHTML(), "<em>First</em> <b>Second</b>");
  assert.equal(await field.inputValue(), "Keep this edit.");
}

// Measure the actual paint color in sRGB, independent of CSS serialization.
function ink(node) {
  const context = document.createElement("canvas").getContext("2d");
  context.fillStyle = getComputedStyle(node).color;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data, byte => {
    const v = byte / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export async function contrast({ article, command, set, requests }) {
  const page = await article('<p style="color:#202020;background:white">Light reading.</p><div id="host"></div>');
  const host = page.locator("#host");
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "custom";
    const brand = document.createElement("p");
    brand.id = "lens-style";
    brand.hidden = true;
    brand.textContent = "My own site";
    document.body.append(brand);
    document.head.replaceChildren();
  });
  await host.evaluate(el => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync("p { background: #17181b; color: white } span { display: inline }");
    const root = el.attachShadow({ mode: "open" });
    root.adoptedStyleSheets = [sheet];
    root.innerHTML = "<p>Evening reading.</p><p>Another line.</p>";
  });
  await command(page, "TRANSLATE_PAGE");
  const light = page.locator("article > p " + translation);
  const dark = host.locator(translation).first();
  await light.waitFor();
  await dark.waitFor();
  assert.equal(await dark.evaluate(node => getComputedStyle(node).display), "block");
  assert.equal(await host.evaluate(el => el.shadowRoot.adoptedStyleSheets.length), 2);
  const count = requests.length;
  await page.emulateMedia({ colorScheme: "dark" });
  for (const [theme, surface] of [["light", "#FFFFFF"], ["dark", "#1C1C1F"], ["system", "#1C1C1F"]]) {
    await set({ theme });
    await command(page, "REFRESH_SETTINGS");
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--lens-srf").trim()), surface);
    assert.equal(await page.locator("html").getAttribute("data-theme"), "custom");
    assert.equal(await page.locator("#lens-style").textContent(), "My own site");
  }
  for (const translationColor of ["green", "blue", "purple", "amber", "black"]) {
    await set({ translationColor });
    await command(page, "REFRESH_SETTINGS");
    assert.ok(1.05 / (await light.evaluate(ink) + 0.05) >= 4.5, translationColor + " on white");
    assert.ok((await dark.evaluate(ink) + 0.05) / 0.06 >= 4.5, translationColor + " on charcoal");
  }
  await light.evaluate(node => {
    node.parentNode.style.cssText = "background:black;color:white";
    node.textContent = "أهلاً بالعالم";
  });
  assert.equal(await light.evaluate(node => getComputedStyle(node).direction), "rtl");
  assert.ok(await light.evaluate(ink) > 0.5);
  assert.equal(requests.length, count);
  await command(page, "RESTORE_ORIGINAL");
  assert.equal(await host.evaluate(el => el.shadowRoot.adoptedStyleSheets.length), 1);
  assert.equal(await host.locator("p").first().innerText(), "Evening reading.");
}

export async function components({ article, command, set }) {
  const page = await article('<section><div id="host"></div></section>');
  const host = page.locator("#host");
  await host.evaluate(el => {
    const child = document.createElement("div");
    child.attachShadow({ mode: "open" });
    el.attachShadow({ mode: "open" }).append(child);
  });
  await set({ autoTranslateEnabled: true, displayMode: "replace" });
  await until(async () => (await command(page, "GET_STATUS")).auto);
  await host.evaluate(el => {
    el.shadowRoot.firstChild.shadowRoot.innerHTML = "<span>Appeared after loading.</span>";
  });
  await host.locator(translation).waitFor();
  assert.equal(await host.locator(translation).innerText(), "OK Appeared after loading.");
  await page.locator("section").evaluate(el => { el.remove(); });
  await until(async () => (await command(page, "GET_STATUS")).translated === 0);
}

export async function floating({ article, command, set, get, requests }) {
  await set({ floatingBubbleEnabled: true });
  const page = await article("<p>Reading by the lake.</p>");
  const wrap = page.locator(".lens-bubble-wrap");
  const main = page.locator(".lens-bubble");
  const title = await main.getAttribute("aria-label");
  await main.click();
  await until(async () => (await command(page, "GET_STATUS")).translated === 1);
  assert.notEqual(await main.getAttribute("aria-label"), title);
  await main.click();
  await until(async () => !(await command(page, "GET_STATUS")).active);
  assert.equal(await main.getAttribute("aria-label"), title);
  assert.equal(requests.length, 1);
  await page.mouse.move(500, 500);
  await main.focus();
  await page.keyboard.press("Tab");
  assert.ok(await page.locator(".lens-auto").evaluate(el => el === document.activeElement));
  await page.keyboard.press("Tab");
  assert.ok(await page.locator(".lens-mode").evaluate(el => el === document.activeElement));
  await page.keyboard.press("Enter");
  await until(async () => (await get()).displayMode === "replace");
  await page.keyboard.press("Escape");
  assert.equal(await wrap.getAttribute("data-open"), "false");
  const position = await main.boundingBox();
  await page.mouse.move(position.x + 19, position.y + 19);
  await page.mouse.down();
  await page.mouse.move(98, 90, { steps: 8 });
  await page.mouse.up();
  await until(async () => (await main.boundingBox()).x < 120);
  assert.equal(await wrap.getAttribute("data-flip"), "down");
  // Dropping closes the menu until the pointer re-enters the button.
  await page.mouse.move(500, 500);
  await main.hover();
  await page.locator(".lens-close").click();
  await main.waitFor({ state: "detached" });
  await set({ floatingBubbleEnabled: true });
  await main.waitFor();
  assert.ok((await main.boundingBox()).x < 120);
  assert.equal(requests.length, 1);
  await main.hover();
  await page.locator(".lens-auto").click();
  await until(async () => (await command(page, "GET_STATUS")).translated === 1);
  assert.deepEqual((await get()).siteRules, [{ host: "127.0.0.1", mode: "always" }]);
}
