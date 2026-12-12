import { describe, expect, it } from "vitest";
import en from "../static/_locales/en/messages.json";
import zh from "../static/_locales/zh_CN/messages.json";
import manifest from "../static/manifest.json";
import pkg from "../package.json";
import options from "../src/options/options.html?raw";
import popup from "../src/popup/popup.html?raw";
import reader from "../src/reader/reader.html?raw";

type Message = { message: string; placeholders?: Record<string, { content: string }> };
const messages: Record<string, Message> = en;

describe("Extension resources", () => {
  it("ships matching locales with valid, consistently numbered placeholders", () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
    for (const [key, entry] of Object.entries(zh) as [string, Message][]) {
      expect(entry.placeholders, key).toEqual(messages[key].placeholders);
      for (const row of [entry, messages[key]]) {
        expect(row.message.trim(), key).toBeTruthy();
        const params = [...row.message.matchAll(/\$(\w+)\$/g)].map(m => m[1].toLowerCase());
        expect([...new Set(params)].sort(), key).toEqual(Object.keys(row.placeholders ?? {}).sort());
      }
    }
  });

  it("resolves every manifest label and matches the package version", () => {
    expect(pkg.version).toBe(manifest.version);
    for (const [, key] of JSON.stringify(manifest).matchAll(/__MSG_(\w+?)__/g)) {
      expect(messages[key]?.message, key).toBeTruthy();
    }
  });

  it.each([["options", options], ["popup", popup], ["reader", reader]])(
    "checks labels, control ids and local scripts in %s", (_, html) => {
      const doc = new DOMParser().parseFromString(html, "text/html");
      for (const [, key] of html.matchAll(/data-i18n(?:-title|-aria|-placeholder)?="([^"]+)"/g)) {
        expect(messages[key]?.message, key).toBeTruthy();
      }
      const ids = [...doc.querySelectorAll("[id]")].map(el => el.id);
      expect(new Set(ids).size).toEqual(ids.length);
      for (const label of doc.querySelectorAll<HTMLLabelElement>("label[for]")) expect(ids).toContain(label.htmlFor);
      for (const script of doc.scripts) expect(script.getAttribute("src")).toMatch(/^[\w-]+\.js$/);
    });
});
