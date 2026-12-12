import { describe, expect, it } from "vitest";
import { exportSettings, importSettings } from "../src/options/backup";
import { normalizeSettings } from "@shared/settings";

const settings = normalizeSettings({ endpoint: "https://models.example/v1", apiKey: "fixture-key" });

describe("settings backups", () => {
  it("omits the key by default and can explicitly include it in a private backup", () => {
    expect(exportSettings(settings, false)).not.toHaveProperty("apiKey");
    expect(exportSettings(settings, true).apiKey).toBe(settings.apiKey);
  });

  it("retains the existing key when restoring preferences for the same service", () => {
    const backup = { ...exportSettings(settings, false), endpoint: "https://models.example/v2" };
    expect(importSettings(backup, settings).apiKey).toBe(settings.apiKey);
  });

  it("never reuses the old key across origins and accepts older backups with explicit keys", () => {
    const backup = { ...exportSettings(settings, false), endpoint: "https://other.example/v1" };
    expect(importSettings(backup, settings).apiKey).toBe("");
    expect(importSettings({ ...backup, apiKey: "imported-key" }, settings).apiKey).toBe("imported-key");
    expect(importSettings({ ...backup, apiKey: "" }, settings).apiKey).toBe("");
  });

  it("rejects unrelated JSON without replacing preferences", () => {
    for (const invalid of [null, [], "preferences", {}, { unrelated: true }]) {
      expect(() => importSettings(invalid, settings)).toThrow();
    }
  });
});

it("strips endpoint secrets and fragments while retaining ordinary API parameters", () => {
  const url = "https://models.example/v1?api-version=2&KEY=secret&access_token=pass&auth=token&other=fixture-key#secret";
  expect(exportSettings({ ...settings, endpoint: url }, false).endpoint).toBe("https://models.example/v1?api-version=2");
  expect(exportSettings({ ...settings, endpoint: url }, true).endpoint).toBe(url);
  expect(exportSettings({ ...settings, endpoint: "https://models.example/fixture-key/v1" }, false).endpoint).toBe("https://models.example");
});

it("rejects ambiguous, malformed or unsafe service data without changing the current settings", () => {
  for (const invalid of [
    { model: "not a backup" }, { targetLang: [] }, { endpoint: "file:///tmp/settings" },
    { endpoint: "https://user:pw@models.test" }, { engine: "model" }, { apiKey: {}, engine: "chrome" },
    { autoTranslateEnabled: "true", engine: "chrome" }, { siteRules: [{ host: "", mode: "always" }] },
    { selectionToolbarRules: {} }, { engine: "unknown" },
  ]) expect(() => importSettings(invalid, settings)).toThrow();
  expect(settings.apiKey).toBe("fixture-key");
});
