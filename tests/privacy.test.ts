import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "@shared/constants";
import { protectMessages, contextPrefix } from "@shared/privacy";
import { requestTranslation, requestTranslationStream, requestDocumentGuide } from "@features/translate/background/translator";

afterEach(() => vi.unstubAllGlobals());
const pii = "Email test.user+news@example.org or call +1 (415) 555-0100.";
const settings = { ...DEFAULT_SETTINGS, endpoint: "https://example.test/v1", model: "test" };
const signal = new AbortController().signal;

it("uses a new reversible token map on every request and honors opt-out", () => {
  const source = [{ role: "user" as const, content: pii + " 手机：13800138000。" }];
  const a = protectMessages(source, true), b = protectMessages(source, true);
  expect(a.messages[0].content).not.toMatch(/example|\(415\)|13800138000/);
  expect(a.messages[0].content).not.toEqual(b.messages[0].content);
  expect(a.restore(a.messages[0].content)).toBe(source[0].content);
  expect(protectMessages(source, false).messages).toBe(source);
});

it.each(["openai", "anthropic"] as const)("redacts inputs and restores output for %s batches, context and guides", async protocol => {
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const raw = String(init.body), body = JSON.parse(raw);
    expect(raw).not.toMatch(/test\.user|example\.org|\(415\)|555-0100/);
    const user = body.messages.at(-1).content;
    const data = JSON.parse(user);
    const output = data.items ? JSON.stringify({ items: [{ id: "1", translated: data.items[0].text }] })
      : data.sample ? JSON.stringify({ topic: data.sample, terms: [] }) : data.sentence;
    return Response.json(protocol === "openai" ? { choices: [{ message: { content: output } }] } : { content: [{ type: "text", text: output }] });
  });
  const config = { ...settings, protocol, glossary: "contact=" + pii };
  expect((await requestTranslation([{ id: "a", text: pii }], config, signal, undefined, { title: pii, host: "" }))[0].translated).toBe(pii);
  expect(await requestTranslationStream("contact", config, signal, () => {}, { title: "", host: "", sentence: pii })).toBe(pii);
  expect((await requestDocumentGuide(pii, config, signal)).topic).toBe(pii);
});

it("restores a token split across SSE frames before showing any deltas", async () => {
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const text = JSON.parse(String(init.body)).messages.at(-1).content;
    const pos = text.indexOf("__LENS_") + 11;
    const sse = [text.slice(0, pos), text.slice(pos)].map(content => "data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n").join("");
    return new Response(sse + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  });
  const chunks: string[] = [];
  expect(await requestTranslationStream(pii, settings, signal, x => chunks.push(x))).toBe(pii);
  expect(chunks.join("")).toBe(pii);
  expect(chunks.every(x => !x.includes("__LENS_"))).toBe(true);
});

it("never restores a contact from a different batch item, title or glossary", async () => {
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const { items } = JSON.parse(body.messages.at(-1).content);
    const rows = [{ id: "1", translated: items[1].text }, { id: "2", translated: items[1].text }];
    return Response.json({ choices: [{ message: { content: JSON.stringify({ items: rows }) } }] });
  });
  const partial = vi.fn();
  const result = await requestTranslation([{ id: "one", text: "A heading" }, { id: "two", text: pii }], settings, signal, partial);
  expect(result[0].translated).toBe("Email [redacted] or call [redacted].");
  expect(result[1].translated).toBe(pii);
  expect(partial.mock.calls[0][0]).toEqual(result);
});

it("round-trips identical contacts and preserves literal text that looks like someone else's token", () => {
  const input = pii.repeat(30) + "__LENS_00000000000000000000000000000000_0__";
  const protectedText = protectMessages([{ role: "user", content: input }], true);
  expect(protectedText.restore(protectedText.messages[0].content, input)).toBe(input);
});

it("avoids sending contact fragments at hard limits in page titles and long excerpts", () => {
  for (const limit of [120, 5500]) {
    const prefix = "x".repeat(limit - 7) + " ";
    for (const contact of ["name@example.org", "+1 (415) 555-0100", "13800138000"]) {
      expect(contextPrefix(prefix + contact + " and more", limit)).toBe(prefix);
      expect(contextPrefix(prefix + contact, prefix.length + contact.length)).toBe(prefix + contact);
    }
    expect(contextPrefix(prefix + "👏".repeat(3), limit - 1)).toBe(prefix + "👏👏");
  }
});
