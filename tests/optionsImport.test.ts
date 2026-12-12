import { afterEach, expect, it, vi } from "vitest";
import html from "../src/options/options.html?raw";
import { SETTINGS_KEY } from "@shared/constants";
import { normalizeSettings } from "@shared/settings";
import { MAX_BACKUP_BYTES } from "../src/options/backup";

afterEach(() => vi.unstubAllGlobals());

it("reviews the destination without displaying the key, and applies changes only on confirmation", async () => {
  document.documentElement.innerHTML = html;
  let saved = normalizeSettings({ endpoint: "https://old.test", apiKey: "old-key" });
  const set = vi.fn(async data => { saved = data[SETTINGS_KEY]; });
  vi.stubGlobal("chrome", {
    i18n: { getMessage: (key: string) => key },
    storage: { local: { get: async () => ({ [SETTINGS_KEY]: saved }), set } },
    runtime: { sendMessage: async () => ({ ok: true, count: 0, bytes: 0 }) },
  });
  await import("../src/options/options");
  document.dispatchEvent(new Event("DOMContentLoaded"));
  const field = (key: string) => document.getElementById(key) as HTMLInputElement;
  await vi.waitFor(() => expect(field("apiKey").value).toBe("old-key"));
  const text = vi.fn(async () => JSON.stringify({
    endpoint: "https://model.test/secret?token=secret", apiKey: "new-key", siteRules: [{ host: "docs.test", mode: "always" }],
  }));
  const upload = (size: number) => {
    Object.defineProperty(field("importFile"), "files", { configurable: true, value: [{ size, text }] });
    field("importFile").dispatchEvent(new Event("change"));
  };
  upload(MAX_BACKUP_BYTES + 1);
  expect(text).not.toHaveBeenCalled();
  upload(400);
  await vi.waitFor(() => expect(field("backupPreview").hidden).toBe(false));
  expect(field("backupPreview").textContent).not.toMatch(/secret|new-key|old-key/);
  expect(field("previewService").textContent).toBe("https://model.test");
  expect(field("previewSites").textContent).toContain("docs.test");
  field("cancelImport").click();
  field("applyImport").click();
  expect(set).not.toHaveBeenCalled();
  upload(400);
  await vi.waitFor(() => expect(field("backupPreview").hidden).toBe(false));
  field("applyImport").click();
  await vi.waitFor(() => expect(field("apiKey").value).toBe("new-key"));
  expect(set).toHaveBeenCalledOnce();
  expect(saved.siteRules).toEqual([{ host: "docs.test", mode: "always" }]);
});
