import { afterEach, expect, it, vi } from "vitest";
import html from "../src/options/options.html?raw";
import { setupSites } from "../src/options/sites";
import { normalizeSettings } from "@shared/settings";
import { SETTINGS_KEY } from "@shared/constants";

afterEach(() => vi.unstubAllGlobals());

it("adds with Enter, filters both lists and removes a single toolbar exception", async () => {
  document.documentElement.innerHTML = html;
  let saved = normalizeSettings({ selectionToolbarRules: [
    { origin: "https://site.test:8080", mode: "manual" }, { origin: "https://blog.org", mode: "off" },
  ] });
  const set = vi.fn(async value => { saved = value[SETTINGS_KEY]; });
  vi.stubGlobal("chrome", {
    i18n: { getMessage: (key: string) => key },
    storage: { local: { get: async () => ({ [SETTINGS_KEY]: saved }), set } },
  });
  const status = vi.fn();
  setupSites(saved, status);
  const host = document.querySelector<HTMLInputElement>("#ruleHost")!;
  const enter = () => host.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
  host.value = "https://alice@site.test";
  expect(enter()).toBe(false);
  expect(status).toHaveBeenCalledWith("siteInvalid", "error");
  expect(set).not.toHaveBeenCalled();
  host.value = "https://site.test:8080/book#here";
  host.dispatchEvent(new Event("input"));
  enter();
  await vi.waitFor(() => expect(host.value).toBe(""));
  expect(saved.siteRules).toEqual([{ host: "site.test", mode: "auto" }]);
  const filter = document.querySelector<HTMLInputElement>("#siteFilter")!;
  filter.value = "site.test";
  filter.dispatchEvent(new Event("input"));
  expect(document.querySelectorAll(".site-rule")).toHaveLength(2);
  document.querySelector<HTMLButtonElement>("#toolbarRules button")!.click();
  await vi.waitFor(() => expect(set).toHaveBeenCalledTimes(2));
  expect(saved.selectionToolbarRules).toEqual([{ origin: "https://blog.org", mode: "off" }]);
  expect(saved.siteRules).toHaveLength(1);
});
