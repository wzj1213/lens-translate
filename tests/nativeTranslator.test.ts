import { afterEach, expect, it, vi } from "vitest";
import { TARGET_LANGUAGES, bcp47For } from "@shared/constants";
import { languageTag, nativeTranslate, sourceLanguage } from "@shared/nativeTranslator";
import { NativePageSession } from "@features/translate/content/nativeSession";
import { Renderer } from "@features/translate/content/render";

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

it("does not abort another consumer when the creator cancels", async () => {
  let finish!: (translator: { translate: (text: string) => Promise<string> }) => void;
  const create = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  vi.stubGlobal("Translator", { availability: async () => "available", create });
  const a = new AbortController();
  const first = nativeTranslate("First.", "ja", "en", a.signal);
  const second = nativeTranslate("Second.", "ja", "en");
  await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  a.abort();
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  finish({ translate: async text => "local " + text });
  expect(await second).toEqual("local Second.");
});

it("removes a download prompt only when the last subscriber leaves", async () => {
  const create = vi.fn();
  vi.stubGlobal("Translator", { availability: async () => "downloadable", create });
  const a = new AbortController(), b = new AbortController();
  const first = nativeTranslate("First.", "hi", "en", a.signal);
  const second = nativeTranslate("Second.", "hi", "en", b.signal);
  const prompts = () => document.querySelectorAll("[data-lens-ui=language-pack]");
  await vi.waitFor(() => expect(prompts()).toHaveLength(1));
  a.abort();
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  expect(prompts()).toHaveLength(1);
  b.abort();
  await expect(second).rejects.toMatchObject({ name: "AbortError" });
  expect(prompts()).toHaveLength(0);
  expect(create).not.toHaveBeenCalled();
});

it("falls back to the source script when detection is missing or the page is multilingual", async () => {
  expect(await sourceLanguage("English has several names for the city of 北京.", "zh-CN")).toBe("en");
  expect(await sourceLanguage("مرحبا بك", "en")).toBe("ar");
  expect(await sourceLanguage("Привет мир", "en")).toBe("ru");
  expect(await sourceLanguage("繁體中文", "zh-TW")).toBe("zh-Hant");
  expect(await sourceLanguage("画面設定", "ja")).toBe("ja");
});

it("uses bounded translator instances, releasing evicted language pairs", async () => {
  const destroy = vi.fn();
  vi.stubGlobal("Translator", { availability: async () => "available",
    create: async () => ({ translate: async () => "done", destroy }) });
  for (const target of ["ar", "es", "nl", "bg", "sv", "ro"]) await nativeTranslate("Text.", target, "en");
  expect(destroy).toHaveBeenCalledTimes(2);
});

it("continues after unsupported languages without retrying the same pair on every row", async () => {
  const availability = vi.fn(async ({ sourceLanguage }) => sourceLanguage === "ar" ? "unavailable" : "available");
  const translate = vi.fn(async (text: string) => "translated " + text);
  vi.stubGlobal("Translator", { availability, create: async () => ({ translate }) });
  const renderer = new Renderer();
  const paint = vi.spyOn(renderer, "applyTranslation");
  const fail = vi.spyOn(renderer, "markError");
  const handlers = { onBusy: vi.fn(), onProgress: vi.fn(), onComplete: vi.fn(), onCancelled: vi.fn(),
    onFatal: vi.fn(), onRetry: vi.fn(), onDropped: vi.fn() };
  const rows = ["مرحبا", "A good day.", "أهلا", "A good day."].map((text, i) => ({ id: String(i), text }));
  const session = new NativePageSession(renderer, rows, handlers, { targetLang: "pt" });
  session.start();
  await vi.waitFor(() => expect(handlers.onComplete).toHaveBeenCalledWith({ completed: 2, total: 4, failed: 2 }));
  expect(handlers.onFatal).not.toHaveBeenCalled();
  expect(availability).toHaveBeenCalledTimes(2);
  expect(translate).toHaveBeenCalledTimes(1);
  expect(fail).toHaveBeenCalledTimes(2);
  expect(paint).toHaveBeenCalledTimes(2);
});

it("provides canonical language tags for presets and valid custom codes", () => {
  for (const target of TARGET_LANGUAGES) expect(languageTag(target)).toBeTruthy();
  expect(bcp47For("pt_br")).toBe("pt-BR");
  expect(bcp47For("a freeform name")).toBeNull();
  expect(bcp47For("constructor")).toBeNull();
});

it("uses evidence in the text for a Chinese variant even when the page has no language tag", async () => {
  expect(await sourceLanguage("這是繁體中文")).toBe("zh-Hant");
  expect(await sourceLanguage("这是简体中文", "zh-Hant")).toBe("zh");
});

it("keeps unsupported-pair guidance in the final result instead of flashing a retry notice", async () => {
  vi.stubGlobal("Translator", { availability: async () => "unavailable" });
  const handlers = { onBusy: vi.fn(), onProgress: vi.fn(), onComplete: vi.fn(), onCancelled: vi.fn(),
    onFatal: vi.fn(), onRetry: vi.fn(), onDropped: vi.fn() };
  new NativePageSession(new Renderer(), [{ id: "test", text: "A full sentence." }], handlers, { targetLang: "hu" }).start();
  await vi.waitFor(() => expect(handlers.onComplete).toHaveBeenCalledWith({
    total: 1, failed: 1, completed: 0, message: "nativePairUnavailable",
  }));
  expect(handlers.onRetry).not.toHaveBeenCalled();
});

it("aborts a hung installed model, disposes late instances and allows a new request", async () => {
  vi.useFakeTimers();
  try {
    const destroy = vi.fn();
    let finish!: () => void;
    let signal!: AbortSignal;
    const create = vi.fn(({ signal: incoming }) => {
      signal = incoming;
      return new Promise(resolve => { finish = () => resolve({ destroy }); });
    });
    vi.stubGlobal("Translator", { availability: async () => "available", create });
    const result = expect(nativeTranslate("Text.", "it", "en")).rejects.toThrow("nativePackFailed");
    await vi.advanceTimersByTimeAsync(30_001);
    await result;
    expect(signal.aborted).toBe(true);
    finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(destroy).toHaveBeenCalledOnce();
    vi.stubGlobal("Translator", { availability: async () => "available",
      create: async () => ({ translate: async () => "Pronto." }) });
    expect(await nativeTranslate("Text.", "it", "en")).toBe("Pronto.");
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});
