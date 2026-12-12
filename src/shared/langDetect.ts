// Lightweight script-based language detection for the source-skip feature.
// Detection is heuristic and intentionally conservative: we only skip a
// paragraph when we are confident it is already in the target language.

export type LangCode =
  | "zh"
  | "ja"
  | "ko"
  | "ru"
  | "ar"
  | "he"
  | "el"
  | "th"
  | "hi"
  | "en"
  | "latin"
  | "unknown";

const SCRIPT_TARGETS: ReadonlySet<LangCode> = new Set(["zh", "ja", "ko", "ru", "ar", "he", "el", "th", "hi"]);

/**
 * Coarse script detection. Order matters: Japanese kana and Korean hangul are
 * checked before Han so Japanese/Korean text is never misread as Chinese.
 */
export function detectBaseLang(text: string): LangCode {
  const sample = text.length <= 600 ? text :
    text.slice(0, 200) + text.slice((text.length >> 1) - 100, (text.length >> 1) + 100) + text.slice(-200);
  const counts: Record<string, number> = {};
  let letters = 0;
  for (const ch of sample) {
    const code = ch.codePointAt(0) ?? 0;
    const script = scriptOf(code);
    if (!script) continue;
    counts[script] = (counts[script] ?? 0) + 1;
    letters += 1;
  }
  if (letters === 0) return "unknown";

  // A short name or example in another script must not hide an entire sentence.
  if ((counts.latin ?? 0) >= 15 && counts.latin >= letters * 0.75) return "latin";
  if ((counts.kana ?? 0) > 0) return "ja";
  if ((counts.hangul ?? 0) > 0) return "ko";
  if ((counts.han ?? 0) > 0) return "zh";

  const ranked = (["cyrillic", "arabic", "hebrew", "greek", "thai", "devanagari", "latin"] as const)
    .map((s) => [s, counts[s] ?? 0] as const)
    .sort((a, b) => b[1] - a[1]);
  const [topScript, topCount] = ranked[0];
  if (topCount === 0) return "unknown";

  switch (topScript) {
    case "cyrillic":
      return "ru";
    case "arabic":
      return "ar";
    case "hebrew":
      return "he";
    case "greek":
      return "el";
    case "thai":
      return "th";
    case "devanagari":
      return "hi";
    default:
      return "latin";
  }
}

function scriptOf(code: number): string | null {
  if ((code >= 0x3040 && code <= 0x30ff) || (code >= 0x31f0 && code <= 0x31ff)) return "kana";
  if (code >= 0xac00 && code <= 0xd7a3) return "hangul";
  if (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0xf900 && code <= 0xfaff)
  )
    return "han";
  if (code >= 0x0400 && code <= 0x04ff) return "cyrillic";
  if ((code >= 0x0600 && code <= 0x06ff) || (code >= 0x0750 && code <= 0x077f)) return "arabic";
  if (code >= 0x0590 && code <= 0x05ff) return "hebrew";
  if (code >= 0x0370 && code <= 0x03ff) return "greek";
  if (code >= 0x0e00 && code <= 0x0e7f) return "thai";
  if (code >= 0x0900 && code <= 0x097f) return "devanagari";
  if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || (code >= 0xc0 && code <= 0x24f))
    return "latin";
  return null;
}

const TARGET_PATTERNS: Array<[RegExp, LangCode]> = [
  [/中文|汉语|漢語|\bchinese\b|^cn$/i, "zh"],
  [/日本語|日语|日語|\bjapanese\b|^jp$/i, "ja"],
  [/한국|韩语|韓語|\bkorean\b|^kr$/i, "ko"],
  [/\benglish\b|英语|英文|英語/i, "en"],
  [/русск|\brussian\b/i, "ru"],
  [/عربية|\barabic\b/i, "ar"],
  [/עברית|\bhebrew\b/i, "he"],
  [/ελλην|\bgreek\b/i, "el"],
  [/ไทย|\bthai\b/i, "th"],
  [/हिन्दी|हिंदी|\bhindi\b/i, "hi"],
];

export function targetLangToCode(targetLang: string): LangCode {
  const t = String(targetLang || "").trim();
  const code = /^(zh|ja|ko|en|ru|ar|he|el|th|hi)(?:[-_][a-z0-9]{2,8})*$/i.exec(t)?.[1];
  if (code) return code.toLowerCase() as LangCode;
  for (const [pattern, language] of TARGET_PATTERNS) {
    if (pattern.test(t)) return language;
  }
  return "unknown";
}

/** Evidence of a specific script, not an attempt to convert between them. */
export function hanLanguage(text: string, hint = ""): "zh" | "zh-Hant" | "ja" {
  if (/^ja(?:$|[-_])/i.test(hint)) return "ja";
  if (/[體語譯漢讀門開個這們會國學網頁資標題時書簡與對為辦發現請關於設應還載話電腦製見後點該區選擇權實張裡說]/.test(text)) return "zh-Hant";
  if (/[体语译汉读门开个这们会国学网页资标题时书简与对为办发现请关于设应还载话电脑见点该区选择权实张说]/.test(text)) return "zh";
  return /^zh[-_](?:Hant|TW|HK|MO)(?:$|[-_])/i.test(hint) ? "zh-Hant" : "zh";
}

const EN_STOPWORDS = new Set([
  "the", "and", "of", "to", "in", "is", "it", "you", "that", "for", "on", "with", "as", "are",
  "this", "be", "at", "by", "an", "or", "we", "your", "can", "will", "from", "have", "not",
]);

function looksEnglish(text: string): boolean {
  const ascii = text.replace(/[^\x00-\x7f]/g, "");
  if (ascii.length / Math.max(text.length, 1) < 0.85) return false;
  const words = ascii.toLowerCase().match(/[a-z']+/g) ?? [];
  if (words.length < 3) return false;
  let hits = 0;
  const seen = new Set<string>();
  for (const w of words) {
    if (EN_STOPWORDS.has(w) && !seen.has(w)) {
      seen.add(w);
      hits += 1;
    }
  }
  return hits >= 2;
}

/**
 * True when `text` is already in the target language and translation can be
 * skipped. Reliable for script-identifiable targets (Chinese, Japanese, …) and
 * uses an English stopword heuristic for English targets. For other Latin-script
 * targets it never skips, to avoid hiding genuinely-foreign text.
 */
export function shouldSkipTranslation(text: string, targetLang: string, hint = ""): boolean {
  const target = targetLangToCode(targetLang);
  if (target === "unknown") return false;
  const base = detectBaseLang(text);

  if (base === "zh") {
    const source = hanLanguage(text, hint);
    if (source === "ja") return target === "ja";
    if (target !== "zh") return false;
    const traditional = /繁體|繁体|traditional|^zh[-_](?:Hant|TW|HK|MO)(?:$|[-_])/i.test(targetLang);
    if (traditional !== (source === "zh-Hant")) return false;
    // A paragraph in two languages can contain a full second sentence.
    if (/[A-Za-z]{2,}(?:[\s,.;:!?'-]+[A-Za-z]+){5,}/.test(text)) return false;
    return true;
  }
  if (target === "ru" && (/^(uk|bg|sr|be)(?:$|[-_])/i.test(hint) || /[ієїґІЄЇҐ]/.test(text))) return false;
  if (SCRIPT_TARGETS.has(target)) return base === target;
  if (target === "en") return base === "latin" && looksEnglish(text);
  return false;
}
