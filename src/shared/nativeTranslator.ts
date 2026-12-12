import { translatePassage } from "./passage";
import { bcp47For } from "./constants";
import { detectBaseLang, hanLanguage } from "./langDetect";
import { t } from "./i18n";

interface LanguagePair { sourceLanguage: string; targetLanguage: string }
interface BrowserTranslator {
  translate(text: string, options: { signal?: AbortSignal }): Promise<string>;
  destroy?(): void;
}
interface NativeApi {
  availability(pair: LanguagePair): Promise<string>;
  create(options: LanguagePair & { signal?: AbortSignal; monitor?: (monitor: EventTarget) => void }): Promise<BrowserTranslator>;
}
interface SharedPair {
  controller: AbortController;
  users: number;
  promise: Promise<BrowserTranslator>;
  translator?: BrowserTranslator;
}

const ready = new Map<string, SharedPair>();
const MAX_PAIRS = 4;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const LOAD_TIMEOUT_MS = 30_000;

export class UnsupportedPair extends Error {
  constructor(readonly pair: LanguagePair) { super(t("nativePairUnavailable")); }
}

export function languageTag(value: string): string {
  const tag = bcp47For(value) ?? value;
  try {
    const locale = new Intl.Locale(tag);
    if (locale.language === "zh") return locale.maximize().script === "Hant" ? "zh-Hant" : "zh";
    return locale.language;
  } catch { return ""; }
}

export async function sourceLanguage(text: string, hint = ""): Promise<string> {
  const script = detectBaseLang(text);
  const page = languageTag(hint);
  if (script === "zh") return hanLanguage(text, page);
  if (script === "ja" || script === "ko") return script;
  try {
    const detected = await chrome.i18n.detectLanguage(text);
    const best = detected.languages[0];
    if (best && best.language !== "und" && (detected.isReliable || best.percentage >= 75)) {
      const lang = languageTag(best.language);
      if (lang && (script !== "latin" || !/^(zh|ja|ko)/.test(lang))) return lang;
    }
  } catch { /* Script and page language are sufficient for many short labels. */ }
  if (script !== "latin" && script !== "unknown") {
    if (script === "ru" && ["uk", "bg", "sr"].includes(page)) return page;
    return script;
  }
  if (script === "latin" && /^(zh|ja|ko|ru|ar|he|el|hi|th)(-|$)/.test(page)) return "en";
  return page || "en";
}

function apiForBrowser(): NativeApi {
  const api = (globalThis as unknown as { Translator?: NativeApi }).Translator;
  if (!api) throw new Error(t("nativeUnavailable"));
  return api;
}

function installPack(api: NativeApi, pair: LanguagePair, signal: AbortSignal): Promise<BrowserTranslator> {
  return new Promise((resolve, reject) => {
    const panel = document.createElement("aside");
    panel.dataset.lensUi = "language-pack";
    panel.setAttribute("role", "status");
    panel.setAttribute("translate", "no");
    panel.style.cssText = "position:fixed;right:14px;bottom:78px;z-index:2147483647;box-sizing:border-box;max-width:calc(100vw - 28px);display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding:12px;background:#fff;color:#182623;border:1px solid #c7d5d0;border-radius:12px;font:14px/1.5 system-ui;box-shadow:0 4px 24px #132f2726";
    const label = document.createElement("span");
    label.textContent = t("nativePack", [pair.sourceLanguage, pair.targetLanguage]);
    const download = document.createElement("button");
    download.textContent = t("nativeDownload");
    const cancel = document.createElement("button");
    cancel.textContent = t("cancelAction");
    for (const button of [download, cancel]) {
      button.type = "button";
      button.style.cssText = "border:0;border-radius:7px;display:inline-block;cursor:pointer;font:600 13px system-ui;padding:7px 11px;background:#e9f2ef;color:#164b3b";
    }
    download.style.background = "#146c52";
    download.style.color = "#fff";
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clean = () => {
      clearTimeout(timer);
      panel.remove();
      signal.removeEventListener("abort", abort);
    };
    const abort = () => {
      controller.abort();
      clean();
      reject(new DOMException(t("nativeCancelled"), "AbortError"));
    };
    cancel.addEventListener("click", event => { if (event.isTrusted) abort(); });
    download.addEventListener("click", async event => {
      if (!event.isTrusted || download.disabled) return;
      download.disabled = true;
      label.textContent = t("nativeProgress", "0");
      timer = setTimeout(() => {
        controller.abort();
        clean();
        reject(new Error(t("nativePackFailed")));
      }, DOWNLOAD_TIMEOUT_MS);
      try {
        const translator = await api.create({ ...pair, signal: controller.signal, monitor(monitor) {
          monitor.addEventListener("downloadprogress", event => {
            const loaded = (event as ProgressEvent).loaded;
            if (Number.isFinite(loaded)) label.textContent = t("nativeProgress", String(Math.round(loaded * 100)));
          });
        } });
        if (controller.signal.aborted) translator.destroy?.();
        else resolve(translator);
      } catch {
        if (!controller.signal.aborted) reject(new Error(t("nativePackFailed")));
      } finally { clean(); }
    });
    panel.append(label, download, cancel);
    document.documentElement.append(panel);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

/** Put a time limit on loading an installed pair, never on a user's decision. */
async function loadPair(api: NativeApi, pair: LanguagePair, signal: AbortSignal): Promise<BrowserTranslator | null> {
  const loader = new AbortController();
  const cancel = () => loader.abort(signal.reason);
  signal.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => loader.abort(new Error(t("nativePackFailed"))), LOAD_TIMEOUT_MS);
  // availability() does not take a signal. Ignore late results even on
  // browsers where cancelling create() has no immediate effect.
  const result = async () => {
    let state: string;
    try { state = await api.availability(pair); }
    catch { throw new UnsupportedPair(pair); }
    loader.signal.throwIfAborted();
    if (state === "unavailable") throw new UnsupportedPair(pair);
    if (state !== "available") return null;
    try {
      const tr = await api.create({ ...pair, signal: loader.signal });
      if (loader.signal.aborted) tr.destroy?.();
      return tr;
    } catch (error) {
      if ((error as Error)?.name === "NotAllowedError") return null;
      throw new Error(t("nativePackFailed"));
    }
  };
  try {
    const aborted = new Promise<never>((_, reject) =>
      loader.signal.addEventListener("abort", () => reject(loader.signal.reason), { once: true }));
    return await Promise.race([result(), aborted]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

async function createPair(api: NativeApi, pair: LanguagePair, signal: AbortSignal): Promise<BrowserTranslator> {
  const translator = await loadPair(api, pair, signal);
  return translator ?? installPack(api, pair, signal);
}

function evictIdle(): void {
  for (const [key, entry] of ready) {
    if (ready.size <= MAX_PAIRS) return;
    if (entry.users || !entry.translator) continue;
    ready.delete(key);
    entry.translator.destroy?.();
  }
}

function acquire(api: NativeApi, pair: LanguagePair, key: string): SharedPair {
  let entry = ready.get(key);
  if (!entry) {
    const controller = new AbortController();
    const created: SharedPair = { controller, users: 0, promise: createPair(api, pair, controller.signal) };
    created.promise.then(translator => {
      if (ready.get(key) === created) created.translator = translator;
      else translator.destroy?.();
    }, () => {
      if (ready.get(key) === created) ready.delete(key);
    });
    entry = created;
  }
  ready.delete(key);
  ready.set(key, entry);
  entry.users++;
  return entry;
}

/** Stop waiting immediately while other consumers can keep using the same pair. */
function waitForPair(entry: SharedPair, signal?: AbortSignal): Promise<BrowserTranslator> {
  if (!signal) return entry.promise;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    entry.promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export async function nativeTranslate(text: string, target: string, hint = "", signal?: AbortSignal,
    unavailable?: Set<string>): Promise<string> {
  signal?.throwIfAborted();
  const api = apiForBrowser();
  const source = languageTag(await sourceLanguage(text, hint));
  signal?.throwIfAborted();
  const dest = languageTag(target);
  if (!source || !dest) throw new Error(t("nativePairUnavailable"));
  if (source === dest) return text;
  const pair = { sourceLanguage: source, targetLanguage: dest };
  const key = source + ":" + dest;
  if (unavailable?.has(key)) throw new UnsupportedPair(pair);
  const entry = acquire(api, pair, key);
  try {
    const translator = await waitForPair(entry, signal);
    return await translatePassage(text, 2000, part => translator.translate(part, { signal }), signal);
  } catch (error) {
    if (error instanceof UnsupportedPair) unavailable?.add(key);
    throw error;
  } finally {
    entry.users--;
    if (!entry.users && !entry.translator && ready.get(key) === entry) {
      ready.delete(key);
      entry.controller.abort();
    }
    evictIdle();
  }
}
