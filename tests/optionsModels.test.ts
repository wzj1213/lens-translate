import { afterEach, expect, it, vi } from "vitest";
import html from "../src/options/options.html?raw";
import { SETTINGS_KEY } from "@shared/constants";
import { normalizeSettings } from "@shared/settings";

afterEach(() => vi.unstubAllGlobals());

it("reveals model controls on demand, ignores stale discovery results and saves an explicit local model", async () => {
  document.documentElement.innerHTML = html;
  let saved = normalizeSettings({});
  let resolve!: (value: unknown) => void;
  const sendMessage = vi.fn(async (request: { type: string }) => {
    if (request.type === "LIST_MODELS") return new Promise(done => { resolve = done; });
    return { ok: true, count: 0, bytes: 0 };
  });
  const set = vi.fn(async value => { saved = value[SETTINGS_KEY]; });
  vi.stubGlobal("chrome", {
    i18n: { getMessage: (key: string) => key },
    storage: { local: { get: async () => ({ [SETTINGS_KEY]: saved }), set } },
    runtime: { sendMessage },
  });
  await import("../src/options/options");
  document.dispatchEvent(new Event("DOMContentLoaded"));
  const field = (id: string) => document.getElementById(id) as HTMLInputElement;
  const change = (id: string, value: string) => {
    field(id).value = value;
    field(id).dispatchEvent(new Event("change", { bubbles: true }));
  };
  await vi.waitFor(() => expect(field("setupHint").hidden).toBe(false));
  expect(field("modelFields").hidden).toBe(true);
  change("engine", "model");
  expect(field("modelFields").hidden).toBe(false);
  change("provider", "ollama");
  expect(field("endpoint").value).toBe("http://localhost:11434/v1");
  expect(field("model").value).toBe("");
  field("saveButton").click();
  expect(set).not.toHaveBeenCalled();
  field("loadModels").click();
  change("provider", "lmstudio");
  resolve({ ok: true, models: ["stale"] });
  await Promise.resolve();
  expect(field("modelChoices").hidden).toBe(true);
  field("loadModels").click();
  resolve({ ok: true, models: ["local-one", "local-two"] });
  await vi.waitFor(() => expect(field("modelChoices").hidden).toBe(false));
  change("modelChoices", "local-two");
  expect(field("model").value).toBe("local-two");
  field("saveButton").click();
  await vi.waitFor(() => expect(set).toHaveBeenCalledTimes(1));
  expect(saved).toMatchObject({ provider: "lmstudio", model: "local-two", engine: "model", endpoint: "http://localhost:1234/v1" });
});
