import assert from "node:assert/strict";
import { once } from "node:events";
import { access } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";

export async function until(check, timeout = 10000) {
  const end = Date.now() + timeout;
  let error;
  while (Date.now() < end) {
    try { if (await check()) return; } catch (reason) { error = reason; }
    await delay(40);
  }
  throw error ?? new Error("Timed out waiting for the browser state");
}

function respond(request, response, requests) {
  if (request.method === "GET" && request.url === "/v1/models") {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ data: [{ id: "local-a" }, { id: "local-b" }] }));
    return;
  }
  if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end('<!doctype html><html lang="en"><title>Book</title><body><article></article></body></html>');
    return;
  }
  let raw = "";
  request.setEncoding("utf8");
  request.on("data", part => { raw += part; });
  request.on("end", async () => {
    try {
      const { messages } = JSON.parse(raw);
      const text = messages.at(-1).content;
      const payload = text.startsWith("{") ? JSON.parse(text) : {};
      const fail = text.includes("Service denied") && !requests.some(row => row.text.includes("Service denied"));
      requests.push({ text, payload, raw });
      response.setHeader("Content-Type", "application/json");
      if (fail) {
        response.statusCode = 403;
        response.end(JSON.stringify({ error: { message: "Check service account private-diagnostics@test.example" } }));
        return;
      }
      if (text === "Stream this text") {
        response.setHeader("Content-Type", "text/event-stream");
        const frame = content => "data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n";
        response.write(frame("First part"));
        await delay(700);
        if (!response.destroyed) response.end(frame(" second part") + "data: [DONE]\n\n");
        return;
      }
      if (text.includes("Slow response")) await delay(600);
      const content = payload.items ? JSON.stringify({ items: payload.items.map(item => ({
        id: item.id, translated: "OK " + item.text,
      })) }) : "OK " + (payload.selection || text);
      response.end(JSON.stringify({ choices: [{ message: { content } }] }));
    } catch {
      response.writeHead(400).end("Invalid test request");
    }
  });
}

/** A clean browser profile, no personal keys and a loopback model fixture. */
export async function launch() {
  const extension = resolve(process.env.LENS_DIST || "dist");
  const executablePath = process.env.CHROMIUM_PATH || chromium.executablePath();
  await access(resolve(extension, "manifest.json"));
  try { await access(executablePath); } catch {
    throw new Error("Run npx playwright-core install chromium, or set CHROMIUM_PATH to Chromium or Chrome for Testing.");
  }
  const requests = [];
  const errors = [];
  const server = createServer((req, res) => respond(req, res, requests));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  let browser;
  const close = async () => {
    try { await browser?.close(); }
    finally { server.close(); server.closeAllConnections(); }
  };
  try {
    // The empty user data dir asks Playwright to create and remove a temporary profile.
    browser = await chromium.launchPersistentContext("", {
      executablePath, headless: true, ignoreDefaultArgs: ["--disable-extensions"],
      args: ["--load-extension=" + extension, "--disable-extensions-except=" + extension,
        "--disable-background-networking", "--no-proxy-server"],
    });
    browser.setDefaultTimeout(10000);
    browser.on("weberror", error => errors.push(error.error().message));
    const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent("serviceworker");
    const base = worker.url().split("/").slice(0, 3).join("/");
    const get = () => worker.evaluate(async () => (await chrome.storage.local.get("lensSettings")).lensSettings);
    const set = patch => worker.evaluate(async patch => {
      const { lensSettings } = await chrome.storage.local.get("lensSettings");
      await chrome.storage.local.set({ lensSettings: { ...lensSettings, ...patch } });
    }, patch);
    const reset = async () => {
      for (const page of browser.pages()) await page.close();
      await worker.evaluate(() => chrome.storage.local.clear());
      await set({
        engine: "model", endpoint: origin + "/v1", model: "test", maxSegments: 50, maxConcurrency: 2,
        cacheEnabled: false, consistentTerms: false, floatingBubbleEnabled: false, autoTranslateDebounceMs: 200,
      });
      requests.length = 0;
      errors.length = 0;
    };
    const command = async (page, command) => {
      const reply = await worker.evaluate(async ({ url, command }) => {
        const tab = (await chrome.tabs.query({})).find(tab => tab.url === url);
        return chrome.tabs.sendMessage(tab.id, { type: "LENS_COMMAND", command });
      }, { url: page.url(), command });
      assert.equal(reply?.ok, true, reply?.error);
      return reply;
    };
    const article = async html => {
      const page = await browser.newPage();
      await page.goto(origin);
      await until(async () => (await command(page, "GET_STATUS")).ok);
      await page.locator("article").evaluate((node, markup) => { node.innerHTML = markup; }, html);
      return page;
    };
    return { browser, requests, errors, base, origin, command, article, reset, get, set, close };
  } catch (error) {
    await close();
    throw error;
  }
}
