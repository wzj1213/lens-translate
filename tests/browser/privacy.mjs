import assert from "node:assert/strict";
import { until } from "./fixtures.mjs";

export async function privacy({ browser, base, set, article, command, requests }) {
  await set({ cacheEnabled: true, maskSensitive: true,
    glossary: "galaxy=星系\nPrivateGlossaryTerm=保密词条", includeContext: false });
  const contact = "Reply to test+news@example.org or call +1 (415) 555-0100.";
  const ordinary = "The nearby galaxy is a fine sight.";
  const page = await article("<p>" + contact + "</p><p>" + ordinary + "</p><p>" + ordinary + "</p>");
  const translate = async () => {
    await command(page, "TRANSLATE_PAGE");
    await until(async () => (await command(page, "GET_STATUS")).translated === 3);
    assert.equal(await page.locator("[data-lens-ui=tr]").first().innerText(), "OK " + contact);
  };
  await translate();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].payload.items.length, 2);
  assert.match(requests[0].raw, /galaxy => 星系/);
  assert.doesNotMatch(requests[0].raw, /example\.org|555-0100|PrivateGlossaryTerm|保密词条|site 127\.0\.0\.1/);
  const options = await browser.newPage();
  await options.goto(base + "/options.html");
  const cache = () => options.evaluate(async () =>
    Object.entries(await chrome.storage.local.get(null)).filter(([key]) => key.startsWith("lens_cache_")));
  await until(async () => (await cache()).length === 1);
  const entries = await cache();
  assert.equal(entries[0][1].t, "OK " + ordinary);
  assert.doesNotMatch(JSON.stringify(entries), /example\.org|555-0100|__LENS_/);

  await command(page, "RESTORE_ORIGINAL");
  await translate();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].payload.items.length, 1);
  assert.match(requests[1].text, /__LENS_/);
  assert.doesNotMatch(requests[1].raw, /galaxy|example\.org|555-0100/);

  await options.click('[data-target="translate"]');
  await options.click("#clearCache");
  await until(async () => (await cache()).length === 0);
  await command(page, "RESTORE_ORIGINAL");
  await translate();
  assert.equal(requests.length, 3);
  assert.equal(requests[2].payload.items.length, 2, "clearing must also invalidate the in-memory cache");
}
