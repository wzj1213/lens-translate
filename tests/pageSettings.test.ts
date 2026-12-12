import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bubblePosition, pageAction } from "../src/background/pageSettings";
import { normalizeSettings } from "@shared/settings";

const url = "https://site.example/story";
let local: Record<string, unknown>;
beforeEach(() => {
  local = {
    lensSettings: normalizeSettings({
      apiKey: "private-key", endpoint: "https://private.example", glossary: "confidential=secret",
      siteRules: [{ host: "other.example", mode: "always" }],
      selectionToolbarRules: [{ origin: "https://site.example", mode: "manual" }],
    }),
  };
  vi.stubGlobal("chrome", { storage: { local: {
    get: async () => structuredClone(local),
    set: async (data: Record<string, unknown>) => { Object.assign(local, data); },
  } } });
});
afterEach(() => vi.unstubAllGlobals());

it("only returns site decisions, never credentials, raw terminology or rules", async () => {
  const data = await pageAction("read", url);
  expect(data).toMatchObject({ auto: false, selectionMode: "manual", engine: "model" });
  expect(JSON.stringify(data)).not.toMatch(/private|apiKey|glossary|secret|confidential|other\.example|siteRules|selectionToolbarRules/);
  expect(await pageAction("read", "https://other.example")).toMatchObject({ auto: true, selectionMode: "auto" });
});

it("serializes simultaneous edits, changes only the sender's hostname and keeps credentials", async () => {
  await Promise.all([pageAction("toggle-auto", url), pageAction("toggle-display", url), pageAction("hide-bubble", url)]);
  expect(local.lensSettings).toMatchObject({
    apiKey: "private-key", endpoint: "https://private.example", displayMode: "replace", floatingBubbleEnabled: false,
    siteRules: [{ host: "other.example", mode: "always" }, { host: "site.example", mode: "always" }],
  });
  expect((await pageAction("read", url)).auto).toBe(true);
});

it("rejects unexpected actions and only stores finite bubble coordinates", async () => {
  await expect(pageAction("unknown" as never, url)).rejects.toThrow();
  await expect(pageAction("toggle-auto", "about:blank")).rejects.toThrow();
  await expect(bubblePosition({ x: Infinity, y: 0 })).rejects.toThrow();
  const point = { x: 15, y: 80, other: "not saved" };
  await bubblePosition(point);
  expect(await bubblePosition()).toEqual({ x: 15, y: 80 });
});
