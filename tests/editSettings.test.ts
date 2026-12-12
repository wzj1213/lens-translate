import { afterEach, expect, it, vi } from "vitest";
import { editSettings, normalizeSettings } from "@shared/settings";
import { SETTINGS_KEY } from "@shared/constants";
import { pageAction } from "../src/background/pageSettings";

afterEach(() => vi.unstubAllGlobals());

it("holds the shared lock through storage writes and releases it on errors", async () => {
  let stored = normalizeSettings({ apiKey: "example" });
  let acquired = false;
  let pending = Promise.resolve();
  const request = vi.fn((name: string, action: () => Promise<unknown>) => {
    expect(name).toBe(SETTINGS_KEY);
    const result = pending.then(async () => {
      acquired = true;
      try { return await action(); } finally { acquired = false; }
    });
    pending = result.then(() => {}, () => {});
    return result;
  });
  vi.stubGlobal("navigator", { locks: { request } });
  vi.stubGlobal("chrome", { storage: { local: {
    get: async () => ({ [SETTINGS_KEY]: stored }),
    set: async (values: Record<string, typeof stored>) => {
      await Promise.resolve();
      expect(acquired).toBe(true);
      stored = values[SETTINGS_KEY];
    },
  } } });
  await Promise.all([
    editSettings(() => ({ targetLang: "English" })),
    expect(editSettings(() => { throw new Error("conflict"); })).rejects.toThrow("conflict"),
    pageAction("toggle-display", "https://news.test/doc"),
    editSettings(({ siteRules }) => ({ siteRules: [...siteRules, { host: "news.test", mode: "never" }] })),
  ]);
  expect(request).toHaveBeenCalledTimes(4);
  expect(stored).toMatchObject({ apiKey: "example", displayMode: "replace", targetLang: "English",
    siteRules: [{ host: "news.test", mode: "never" }] });
});
