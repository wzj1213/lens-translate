import { TARGET_LANGUAGES } from "@shared/constants";
import { applyI18n, t } from "@shared/i18n";
import { loadSettings, normalizeSettings, saveSettings } from "@shared/settings";
import { isAutoOnFor, setAutoForHost } from "@shared/siteRules";
import { selectionModeFor, selectionOrigin, setSelectionModeFor } from "@shared/selectionRules";
import type { ContentCommand, DisplayMode, PageStatus, SelectionToolbarMode, Settings, ThemeMode } from "@shared/types";

const statusEl = byId("status");

const COMMAND_BUTTONS: Record<string, ContentCommand> = {
  translatePage: "TOGGLE_PAGE",
  translateSelection: "TRANSLATE_SELECTION",
  captions: "TOGGLE_CAPTIONS",
  retryFailed: "RETRY_FAILED",
  resumeAuto: "RESUME_AUTO",
  stopTranslation: "STOP_TRANSLATION",
  showSelectionToolbar: "SHOW_SELECTION_TOOLBAR",
};

let settings: Settings;
let host = "";
let tab: chrome.tabs.Tab | undefined;
let savingSelectionMode = false;
let saving = false;
let busy = false;
let isPdf = false;
let pageRevision = 0;
const targetLang = byId("targetLang") as HTMLSelectElement;
const isReady = () => settings.engine === "chrome" || Boolean(settings.endpoint && settings.model);

document.addEventListener("DOMContentLoaded", init);

async function init(): Promise<void> {
  applyI18n();
  document.documentElement.lang = chrome.i18n.getUILanguage?.() || "en";
  settings = await loadSettings();
  applyDocTheme(settings.theme);

  tab = await getActiveTab();
  host = hostFromUrl(tab?.url);
  isPdf = Boolean(host && /(?:\.pdf(?:$|[?#])|\/pdf\/[^?#]+)/i.test(tab?.url ?? ""));
  for (const name of new Set([...TARGET_LANGUAGES, settings.targetLang])) targetLang.add(new Option(name, name));
  targetLang.add(new Option(t("moreLanguages"), ""));
  targetLang.onchange = () => {
    const next = targetLang.value;
    if (!next) {
      targetLang.value = settings.targetLang;
      void chrome.runtime.openOptionsPage();
      return;
    }
    void update({ targetLang: next }).then(ok => {
      if (ok) setStatus(t("targetUpdated"), "success");
    });
  };
  render();
  if (!host && !isPdf) setStatus(t("unsupportedPage"), "info");
  else if (!isReady()) setStatus(t("toastNeedConfig"), "error");

  for (const [id, command] of Object.entries(COMMAND_BUTTONS)) {
    byId(id).addEventListener("click", () => void sendCommand(command));
  }
  byId("openReader").addEventListener("click", () => {
    const url = tab?.url;
    let reader = chrome.runtime.getURL("reader.html");
    if (url && isPdf) {
      reader += "#" + new URLSearchParams({ pdf: url });
    }
    void chrome.tabs.create({ url: reader });
    window.close();
  });
  byId("toggleAuto").addEventListener("click", () => void toggleAuto());
  byId("toggleBubble").addEventListener("click", () => void toggleBubble());
  byId("openOptions").addEventListener("click", () => chrome.runtime.openOptionsPage());
  for (const button of modeButtons()) {
    button.addEventListener("click", () => void setDisplayMode(button.dataset.mode as DisplayMode));
  }
  for (const button of selectionModeButtons()) {
    button.addEventListener("click", () => void setSelectionMode(button.dataset.selectionMode as SelectionToolbarMode));
  }

  void refreshPageState();
}

/** Paint every control from the current settings — one render path, no drift. */
function render(): void {
  targetLang.value = settings.targetLang;
  targetLang.disabled = saving;
  byId("engine").textContent = settings.engine === "chrome" ? t("popupNative") : settings.model;
  byId("translatePage").toggleAttribute("disabled", saving || busy || !host || !isReady());
  byId("translateSelection").toggleAttribute("disabled", saving || !host || !isReady());
  byId("translatePage").hidden = isPdf;
  byId("translateSelection").hidden = isPdf;
  byId("openReader").classList.toggle("primary", isPdf);
  byId("openReader").textContent = t(isPdf ? "readThisPdf" : "openReader");
  byId("toggleBubble").toggleAttribute("disabled", saving);
  byId("captions").hidden = !/^(?:www\.|m\.)?youtube\.com$/.test(host) ||
    !/^\/(?:watch(?:$|\?)|shorts\/)/.test((tab?.url || "").replace(/^https?:\/\/[^/]+/, ""));
  const auto = host ? isAutoOnFor(settings, host) : settings.autoTranslateEnabled;
  setSwitch(byId("toggleAuto"), auto);
  byId("autoScope").textContent = host || t("thisSite");
  byId("toggleAuto").toggleAttribute("disabled", !host || saving || isPdf);

  setSwitch(byId("toggleBubble"), settings.floatingBubbleEnabled);

  for (const button of modeButtons()) {
    button.disabled = saving;
    const active = button.dataset.mode === settings.displayMode;
    button.dataset.active = active ? "true" : "false";
    button.setAttribute("aria-pressed", active ? "true" : "false");
  }

  const origin = selectionOrigin(tab?.url);
  const selectionMode = selectionModeFor(settings, origin);
  byId("selectionScope").textContent = origin || t("unsupportedPage");
  for (const button of selectionModeButtons()) {
    const active = button.dataset.selectionMode === selectionMode;
    button.dataset.active = String(active);
    button.setAttribute("aria-pressed", String(active));
    button.disabled = !origin || savingSelectionMode || saving || isPdf;
  }
  byId("selectionHint").textContent = t({
    auto: "selectionToolbarAutoHint",
    manual: "selectionToolbarManualHint",
    off: "selectionToolbarOffHint",
  }[selectionMode]);
  byId("showSelectionToolbar").hidden = selectionMode !== "manual" || !origin || isPdf;
  byId("showSelectionToolbar").toggleAttribute("disabled", !origin || selectionMode === "off" || savingSelectionMode);
}

/** Reflect what the page is actually showing (translated / busy) on the CTA. */
async function refreshPageState(): Promise<void> {
  if (!tab?.id || !host || isPdf) return;
  const revision = ++pageRevision;
  try {
    const status = (await chrome.tabs.sendMessage(tab.id, {
      type: "LENS_COMMAND",
      command: "GET_STATUS",
    })) as (PageStatus & { ok: boolean }) | undefined;
    if (!status?.ok || revision !== pageRevision) return;
    byId("captions").textContent = t(status.captions ? "captionsStop" : "captionsStart");
    const cta = byId("translatePage");
    busy = Boolean(status.busy);
    const failed = status.failed ?? 0;
    const done = (status.translated ?? 0) + failed;
    const total = done + (status.pending ?? 0);
    cta.toggleAttribute("disabled", busy || saving || !isReady());
    if (busy) cta.textContent = t("translating") + (total ? " " + done + "/" + total : "");
    else cta.textContent = t(status.active ? "showOriginal" : "translatePage");
    byId("stopTranslation").hidden = !busy;
    byId("retryFailed").hidden = busy || !failed;
    byId("retryFailed").textContent = t("retryFailed") + " (" + failed + ")";
    byId("resumeAuto").hidden = !status.autoPaused;
    byId("recovery").hidden = (busy || !failed) && !status.autoPaused;
    if (busy) {
      window.setTimeout(() => { if (revision === pageRevision) void refreshPageState(); }, 400);
    }
  } catch {
    // No content script on this page yet — the CTA keeps its default label.
  }
}

async function sendCommand(command: ContentCommand): Promise<void> {
  if (saving || savingSelectionMode) return;
  setStatus(t("statusSending"), "info");
  try {
    if (!tab?.id || !/^https?:/i.test(tab.url ?? "")) throw new Error(t("unsupportedPage"));
    const response = await sendToTab(tab.id, command);
    if (!response?.ok) throw new Error(response?.error || t("toastFailed"));
    setStatus(t("statusReady"), "success");
    window.close();
  } catch (error) {
    setStatus(error instanceof Error ? error.message : t("toastFailed"), "error");
  }
}

async function sendToTab(tabId: number, command: ContentCommand): Promise<{ ok: boolean; error?: string }> {
  const message = { type: "LENS_COMMAND", command };
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ["content_script.js"] });
    return chrome.tabs.sendMessage(tabId, message);
  }
}

/**
 * Auto-translate is scoped to the site in the active tab. It writes a per-site
 * rule, which beats both the global default and any broader rule — so the switch
 * always reflects, and always changes, what this site actually does.
 */
async function toggleAuto(): Promise<void> {
  if (!host) return;
  const next = !isAutoOnFor(settings, host);
  if (await update(latest => ({ siteRules: setAutoForHost(latest, host, next) }))) {
    setStatus(t(next ? "autoOnHost" : "autoOffHost", [host]), next ? "success" : "info");
  }
}

async function toggleBubble(): Promise<void> {
  const next = !settings.floatingBubbleEnabled;
  if (!await update({ floatingBubbleEnabled: next })) return;
  setStatus(t(next ? "floatingBubble" : "disableBubble"), next ? "success" : "info");
}

async function setDisplayMode(mode: DisplayMode): Promise<void> {
  if (!mode || mode === settings.displayMode) return;
  if (!await update({ displayMode: mode })) return;
  // Already-translated pages re-render in place; no re-translation needed.
  setStatus(t(mode === "bilingual" ? "displayBilingual" : "displayReplace"), "success");
}

async function setSelectionMode(mode: SelectionToolbarMode): Promise<void> {
  const origin = selectionOrigin(tab?.url);
  if (!origin || savingSelectionMode) return;
  savingSelectionMode = true;
  render();
  try {
    const latest = await loadSettings();
    const next = normalizeSettings({ ...latest, selectionToolbarRules: setSelectionModeFor(latest, origin, mode) });
    await saveSettings(next);
    settings = next;
    setStatus(t("selectionToolbarSaved"), "success");
  } catch (error) {
    setStatus(error instanceof Error ? error.message : t("toastFailed"), "error");
  } finally {
    savingSelectionMode = false;
    render();
  }
}

/** Re-read before writing so a concurrent options-page save is not clobbered. */
async function update(patch: Partial<Settings> | ((latest: Settings) => Partial<Settings>)): Promise<boolean> {
  if (saving || savingSelectionMode) return false;
  saving = true;
  render();
  try {
    const latest = await loadSettings();
    const next = normalizeSettings({ ...latest, ...(typeof patch === "function" ? patch(latest) : patch) });
    await saveSettings(next);
    settings = next;
    if (tab?.id && host && !isPdf) {
      await chrome.tabs.sendMessage(tab.id, { type: "LENS_COMMAND", command: "REFRESH_SETTINGS" }).catch(() => undefined);
    }
    return true;
  } catch (error) {
    setStatus(error instanceof Error ? error.message : t("toastFailed"), "error");
    return false;
  } finally {
    saving = false;
    render();
    void refreshPageState();
  }
}

function modeButtons(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>("#displayMode button")];
}

function selectionModeButtons(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>("#selectionToolbarMode button")];
}

function setSwitch(el: HTMLElement, on: boolean): void {
  el.dataset.on = on ? "true" : "false";
  el.setAttribute("aria-checked", on ? "true" : "false");
}

async function getActiveTab(): Promise<chrome.tabs.Tab | undefined> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0];
}

function hostFromUrl(url: string | undefined): string {
  try {
    if (!url || !/^https?:/i.test(url)) return "";
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

function applyDocTheme(theme: ThemeMode): void {
  const root = document.documentElement;
  if (theme === "light" || theme === "dark") root.setAttribute("data-theme", theme);
  else root.removeAttribute("data-theme");
}

function byId(id: string): HTMLElement {
  return document.getElementById(id) as HTMLElement;
}

function setStatus(message: string, tone: "info" | "success" | "error"): void {
  statusEl.textContent = message;
  statusEl.dataset.tone = tone;
}
