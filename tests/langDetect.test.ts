import { describe, expect, it } from "vitest";
import { detectBaseLang, shouldSkipTranslation, targetLangToCode } from "@shared/langDetect";

describe("detectBaseLang", () => {
  it("detects Chinese Han text", () => {
    expect(detectBaseLang("这是一段中文文本")).toBe("zh");
  });
  it("detects Japanese (kana wins over Han)", () => {
    expect(detectBaseLang("これは日本語のテキストです")).toBe("ja");
  });
  it("detects Korean before Han", () => {
    expect(detectBaseLang("이것은 한국어 문장입니다")).toBe("ko");
  });
  it("detects Latin / Cyrillic", () => {
    expect(detectBaseLang("This is plain english text")).toBe("latin");
    expect(detectBaseLang("Это русский текст")).toBe("ru");
  });
});

describe("targetLangToCode", () => {
  it("maps common target labels", () => {
    expect(targetLangToCode("简体中文")).toBe("zh");
    expect(targetLangToCode("English")).toBe("en");
    expect(targetLangToCode("日本語")).toBe("ja");
  });
});

describe("shouldSkipTranslation", () => {
  it("skips Chinese text when target is Chinese", () => {
    expect(shouldSkipTranslation("已经是中文了", "简体中文")).toBe(true);
  });
  it("does not skip English when target is Chinese", () => {
    expect(shouldSkipTranslation("This is english", "简体中文")).toBe(false);
  });
  it("skips obvious English when target is English", () => {
    expect(shouldSkipTranslation("This is the text that we want to read", "English")).toBe(true);
  });
  it("does not skip French when target is English", () => {
    expect(shouldSkipTranslation("Bonjour ceci provient du journal matinal", "English")).toBe(false);
  });
});

it("distinguishes Chinese variants and respects Japanese Han-only fragments", () => {
  expect(shouldSkipTranslation("这是一段简体中文", "繁體中文")).toBe(false);
  expect(shouldSkipTranslation("這是一段繁體中文", "简体中文")).toBe(false);
  expect(shouldSkipTranslation("這是一段繁體中文", "zh-TW")).toBe(true);
  expect(shouldSkipTranslation("画面設定", "简体中文", "ja-JP")).toBe(false);
  expect(shouldSkipTranslation("画面設定", "日本語", "ja")).toBe(true);
  expect(shouldSkipTranslation("Зміна мови", "Русский", "uk")).toBe(false);
});

it("does not confuse fragments of unrelated language names with ISO codes", () => {
  expect(targetLangToCode("Punjabi")).toBe("unknown");
  expect(targetLangToCode("Javanese")).toBe("unknown");
  expect(targetLangToCode("zh-Hant-HK")).toBe("zh");
  expect(targetLangToCode("हिन्दी")).toBe("hi");
  expect(targetLangToCode("en_US")).toBe("en");
});

it("does not skip English at the end of a long Chinese paragraph", () => {
  const text = "这里有一些介绍。".repeat(125) + "This guide only covers the first step.";
  expect(shouldSkipTranslation(text, "简体中文")).toBe(false);
  expect(shouldSkipTranslation("关于 Chrome 和 GitHub 的设置", "简体中文")).toBe(true);
});
