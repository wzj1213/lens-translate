import { describe, expect, it, vi } from "vitest";
import { splitPassage, translatePassage } from "@shared/passage";
import { createCacheKey } from "@shared/cacheKey";
import { isTranslatableTextValue } from "@features/translate/content/paragraphGrouper";

describe("Long passages", () => {
  it("accepts an article-sized paragraph and preserves punctuation and separators", () => {
    const paragraph = "This long article uses examples. There are also notes. ".repeat(150).trim();
    expect(isTranslatableTextValue(paragraph)).toBe(true);
    const pieces = splitPassage(paragraph, 1100);
    expect(pieces.length).toBeGreaterThan(4);
    expect(pieces.every(p => p.text.length <= 1100 && p.text.endsWith("."))).toBe(true);
    expect(pieces.map(p => p.text + p.separator).join("")).toBe(paragraph);
  });

  it("keeps contacts together when a boundary falls inside the value", () => {
    for (const contact of ["example.user+news@example.com", "+1 (415) 555-0100"]) {
      for (let i = 1; i < contact.length; i++) {
        const text = "说明".repeat(i) + " " + contact + " 之后还会有更多说明".repeat(2);
        const parts = splitPassage(text, 2 * i + 9);
        expect(parts.some(p => p.text.includes(contact))).toBe(true);
        expect(parts.map(p => p.text + p.separator).join("")).toBe(text);
      }
    }
  });

  it("never splits an emoji in a long unbroken sentence", () => {
    const text = "😀".repeat(141);
    expect(splitPassage(text, 29).every(p => /^😀+$/u.test(p.text))).toBe(true);
  });

  it("preserves line breaks, including blank lines, in finished text and deltas", async () => {
    const text = "Start here.\n\nStep 1.\nStep 2.\n\nConclusion.";
    const deltas: string[] = [];
    const output = await translatePassage(text, 14, async part => {
      deltas.push(part.toUpperCase());
      return part.toUpperCase();
    }, undefined, separator => deltas.push(separator));
    expect(output).toBe(text.toUpperCase());
    expect(deltas.join("")).toBe(output);
  });

  it("does not issue a follow-up request after cancellation", async () => {
    const controller = new AbortController();
    const request = vi.fn(async (text: string) => { controller.abort(); return text; });
    await expect(translatePassage("A long paragraph. ".repeat(200), 300, request, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("distinguishes drafts whose only difference is the paragraph layout", async () => {
    const options = { endpoint: "https://example.com", model: "m", targetLang: "en", multiline: true };
    expect(await createCacheKey(options, "one\ntwo")).not.toBe(await createCacheKey(options, "one two"));
  });
});
