import assert from "node:assert/strict";
import { until } from "./fixtures.mjs";

export async function captions({ browser, command, requests }) {
  const page = await browser.newPage();
  // This route is fulfilled entirely in process. No YouTube account or traffic.
  await page.route("https://www.youtube.com/**", route => route.fulfill({
    contentType: "text/html",
    body: '<p>Article next to the video.</p><video hidden></video><div class="html5-video-player" style="position:relative;width:720px;height:410px">' +
      '<video id="playing" muted></video><span class="ytp-caption-segment">Slow response</span></div>',
  }));
  await page.goto("https://www.youtube.com/watch?v=fixture");
  await until(async () => (await command(page, "GET_STATUS")).ok);
  await command(page, "TRANSLATE_PAGE");
  await until(async () => !(await command(page, "GET_STATUS")).busy);
  assert.deepEqual(requests.flatMap(row => row.payload.items.map(item => item.text)), ["Article next to the video."]);
  assert.equal(await page.locator(".html5-video-player [data-lens]").count(), 0);
  const toggle = () => command(page, "TOGGLE_CAPTIONS");
  const overlay = page.locator(".lens-captions");
  const waitFor = text => page.waitForFunction(value => document.querySelector(".lens-captions")?.textContent === value, text);
  assert.equal((await toggle()).captions, true);
  await until(() => requests.some(request => request.text === "Slow response"));
  await page.evaluate(() => {
    const video = document.querySelector("#playing");
    video.dispatchEvent(new Event("seeking"));
    video.dispatchEvent(new Event("seeked"));
    document.querySelector(".ytp-caption-segment").textContent = "After seek";
  });
  await waitFor("OK After seek");
  await page.locator(".ytp-caption-segment").evaluate(node => { node.textContent = "已经是中文了。"; });
  await overlay.waitFor({ state: "hidden" });
  assert.ok(!requests.some(request => request.text.includes("已经是中文了")));
  assert.equal((await toggle()).captions, false);
  await page.evaluate(async () => {
    document.querySelector(".ytp-caption-segment").textContent = "";
    const video = document.querySelector("#playing");
    const canvas = document.createElement("canvas");
    video.srcObject = canvas.captureStream(1);
    canvas.getContext("2d").fillRect(0, 0, 100, 100);
    const track = video.addTextTrack("subtitles", "Test", "en");
    track.mode = "hidden";
    track.addCue(new VTTCue(0, 30, "A text track"));
    await video.play();
  });
  assert.equal((await toggle()).captions, true);
  await waitFor("A text track\nOK A text track");
  await page.evaluate(() => document.dispatchEvent(new Event("yt-navigate-start")));
  await overlay.waitFor({ state: "detached" });
  assert.equal((await command(page, "GET_STATUS")).captions, false);
}

export async function images({ browser, base, requests, set }) {
  await set({ reviewOcr: true });
  const tabs = await Promise.all([browser.newPage(), browser.newPage()]);
  await Promise.all(tabs.map(page => page.goto(base + "/reader.html?mode=image&tab=42")));
  await tabs[0].evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 960;
    canvas.height = 300;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 960, 300);
    ctx.fillStyle = "#111";
    ctx.font = "64px sans-serif";
    ctx.fillText("Look west after sunset.", 40, 140);
    await chrome.storage.session.set({ "lensImage:42": { id: "menu", url: canvas.toDataURL() } });
  });
  const visible = async () => (await Promise.all(tabs.map(page => page.isVisible("#workspace")))).filter(Boolean).length;
  await until(async () => (await Promise.all(tabs.map(page => page.inputValue("#source")))).some(text => /sunset/i.test(text)), 30000);
  assert.equal(await visible(), 1, "only one reader may claim the image");
  assert.deepEqual(await tabs[0].evaluate(() => chrome.storage.session.get("lensImage:42")), {});
  assert.equal(requests.length, 0);
}

export async function reader({ browser, base, requests, set }) {
  const page = await browser.newPage();
  let ocrWorkers = 0;
  page.on("worker", worker => { if (worker.url().endsWith("/ocr/worker.min.js")) ocrWorkers++; });
  await page.setContent('<style>@page{size:700px 850px;margin:0}</style>' +
    '<p style="break-after:page">Reading the night sky</p><div style="break-after:page"><img width="600"></div><img width="600">');
  const png = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 500;
    const pen = canvas.getContext("2d");
    pen.fillStyle = "white";
    pen.fillRect(0, 0, 1200, 500);
    pen.fillStyle = "black";
    pen.font = "60px sans-serif";
    pen.fillText("Read the evening sky", 48, 150);
    pen.fillText("Look west after sunset.", 48, 280);
    const [img, next] = document.querySelectorAll("img");
    img.src = canvas.toDataURL();
    pen.fillStyle = "white";
    pen.fillRect(0, 0, 1200, 500);
    pen.fillStyle = "black";
    pen.fillText("Find the north star", 48, 150);
    next.src = canvas.toDataURL();
    await img.decode();
    await next.decode();
    return img.src;
  });
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  await page.goto(base + "/reader.html");
  await page.setInputFiles("#file", { name: "sample.pdf", mimeType: "application/pdf", buffer: pdf });
  await page.locator(".region").first().click();
  const result = page.locator("#result");
  await until(async () => (await result.textContent()).includes("OK Reading"));
  assert.equal(await page.locator("#pageTotal").innerText(), "/ 3");
  await page.click("#larger");
  assert.equal(await page.locator("#fit").innerText(), "125%");
  await page.click("#next");
  await page.locator("#ocrControls").waitFor();
  await page.click("#recognize");
  await until(async () => /sunset/i.test(await result.textContent()), 30000);
  assert.equal(requests.length, 2);
  await set({ reviewOcr: true });
  await page.click("#next");
  await page.click("#recognize");
  await until(async () => /north star/i.test(await page.inputValue("#source")) && await page.isEnabled("#translate"), 30000);
  assert.equal(await result.textContent(), "");
  assert.equal(requests.length, 2);
  assert.equal(ocrWorkers, 1);
  await set({ reviewOcr: false });
  await page.setViewportSize({ width: 350, height: 800 });
  await page.emulateMedia({ colorScheme: "dark" });
  const scheme = () => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
  await until(async () => await scheme() === "dark");
  await set({ theme: "light" });
  await until(async () => await scheme() === "light");
  await set({ theme: "system" });
  await until(async () => await scheme() === "dark");
  await page.evaluate(async png => {
    const file = new File([await (await fetch(png)).blob()], "image.png", { type: "image/png" });
    const data = new DataTransfer();
    data.items.add(file);
    document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, png);
  const waitForReview = () => page.waitForFunction(() => {
    return /sunset/i.test(document.querySelector("#source").value) && !document.querySelector("#translate").disabled;
  }, undefined, { timeout: 30000 });
  await waitForReview();
  assert.equal(ocrWorkers, 2, "a new document must not inherit the previous OCR engine");
  assert.equal(await result.textContent(), "");
  assert.equal(requests.length, 2);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.fill("#source", "Edited text");
  await page.press("#source", "Control+Enter");
  await until(async () => await result.textContent() === "OK Edited text");
  assert.equal(requests.at(-1).text, "Edited text");

  await set({ reviewOcr: true });
  await page.setInputFiles("#file", { name: "scan.png", mimeType: "image/png", buffer: Buffer.from(png.split(",")[1], "base64") });
  await waitForReview();
  assert.equal(requests.length, 3);
  assert.equal(await result.textContent(), "");

  const target = page.locator("#target");
  assert.equal(await target.inputValue(), "简体中文");
  await page.fill("#source", "Stream this text");
  await page.click("#translate");
  await until(async () => await result.textContent() === "First part");
  assert.equal(await page.isDisabled("#copyResult"), true);
  await target.selectOption("日本語");
  assert.equal(await result.textContent(), "");
  assert.equal(await page.inputValue("#source"), "Stream this text");
  assert.equal(requests.length, 4);
  await page.click("#translate");
  await until(async () => await result.textContent() === "First part second part" && await page.isEnabled("#copyResult"));
  assert.match(requests.at(-1).raw, /日本語/);
  assert.equal(await result.getAttribute("lang"), "ja");
  await set({ targetLang: "Deutsch" });
  await until(async () => (await target.locator("option").first().textContent()) === "Deutsch");
  assert.equal(await target.inputValue(), "日本語");
  await page.setInputFiles("#file", { name: "another.pdf", mimeType: "application/pdf", buffer: pdf });
  await page.locator(".region").first().waitFor();
  assert.equal(await target.inputValue(), "Deutsch");
  await page.fill("#source", "Stream this text");
  await page.click("#translate");
  await until(async () => await result.textContent() === "First part");
  await page.click("#next");
  await page.locator("#ocrControls").waitFor();
  assert.equal(await result.textContent(), "");
  assert.equal(await page.inputValue("#source"), "");
}
