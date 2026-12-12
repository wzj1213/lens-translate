import { languageTag, nativeTranslate } from "@shared/nativeTranslator";
import { DEFAULT_SETTINGS, PROVIDER_PRESETS, TARGET_LANGUAGES } from "@shared/constants";
import { applyI18n, t } from "@shared/i18n";
import { httpOrigin, normalizeEndpoint } from "@shared/endpoint";
import { exportSettings, importSettings } from "./backup";
import { sendToRuntime } from "@shared/messaging";
import { editSettings, loadSettings, normalizeSettings } from "@shared/settings";
import { removeSiteRule, upsertSiteRule } from "@shared/siteRules";
import type { CacheStatsResponse, ProviderId, Settings, SiteRule, SiteRuleMode, ThemeMode } from "@shared/types";

const form = document.getElementById("settingsForm") as HTMLFormElement;
const statusEl = document.getElementById("status") as HTMLElement;
let currentRules: SiteRule[] = [];
let keyOrigin = "";
let baseline: Settings;
let requestId = 0;
let nativeTest: AbortController | null = null;

function $(id: string): HTMLInputElement & HTMLSelectElement & HTMLTextAreaElement {
  return document.getElementById(id) as never;
}

document.addEventListener("DOMContentLoaded", init);

async function init(): Promise<void> {
  applyI18n();
  document.documentElement.lang = chrome.i18n.getUILanguage?.() || "en";
  populateProviders();
  populateDatalist("langList", TARGET_LANGUAGES);

  const settings = await loadSettings();
  currentRules = settings.siteRules;
  fillForm(settings);
  applyDocTheme(settings.theme);
  renderRules();
  void refreshCacheStats();

  setupNav();
  form.addEventListener("submit", onSave);
  $("engine").addEventListener("change", updateSetupHint);
  $("endpoint").addEventListener("input", clearModelChoices);
  $("protocol").addEventListener("change", clearModelChoices);
  $("apiKey").addEventListener("input", clearModelChoices);
  $("loadModels").addEventListener("click", () => void onListModels());
  $("modelChoices").addEventListener("change", () => {
    if ($("modelChoices").value) $("model").value = $("modelChoices").value;
  });
  $("revealKey").addEventListener("click", () => showKey($("apiKey").getAttribute("type") === "password"));
  window.addEventListener("blur", () => showKey(false));
  window.addEventListener("pagehide", () => nativeTest?.abort());
  form.addEventListener("input", () => {
    nativeTest?.abort();
    if (!nativeTest) setStatus("", "info");
  });
  form.addEventListener("invalid", event => {
    if (!(event.target instanceof HTMLElement)) return;
    const panel = event.target.closest<HTMLElement>("[data-panel]");
    if (panel) document.querySelector<HTMLButtonElement>('[data-target="' + panel.dataset.panel + '"]')?.click();
  }, true);
  $("provider").addEventListener("change", onProviderChange);
  $("endpoint").addEventListener("change", syncKeyOrigin);
  $("apiKey").addEventListener("input", () => { keyOrigin = httpOrigin($("endpoint").value); });
  $("theme").addEventListener("change", () => applyDocTheme($("theme").value as ThemeMode));
  document.getElementById("testButton")!.addEventListener("click", onTest);
  document.getElementById("clearCache")!.addEventListener("click", onClearCache);
  document.getElementById("addRule")!.addEventListener("click", onAddRule);
  document.getElementById("exportBtn")!.addEventListener("click", onExport);
  document.getElementById("importBtn")!.addEventListener("click", () => $("importFile").click());
  $("importFile").addEventListener("change", onImport);
}

function populateProviders(): void {
  const select = $("provider");
  select.innerHTML = "";
  for (const preset of Object.values(PROVIDER_PRESETS)) {
    select.append(new Option(preset.name, preset.id));
  }
  select.append(new Option(t("providerCustom"), "custom"));
}

function populateDatalist(id: string, values: readonly string[]): void {
  const list = document.getElementById(id) as HTMLDataListElement;
  list.innerHTML = "";
  for (const value of values) list.append(new Option(value));
}

function onProviderChange(): void {
  $("engine").value = "model";
  const id = $("provider").value as ProviderId;
  const preset = id === "custom" ? null : PROVIDER_PRESETS[id];
  if (preset) {
    $("protocol").value = preset.protocol;
    $("endpoint").value = preset.endpoint;
    if (!$("model").value || !preset.models.includes($("model").value)) {
      $("model").value = preset.models[0] ?? "";
    }
    populateDatalist("modelList", preset.models);
  }
  syncKeyOrigin();
  clearModelChoices();
  updateSetupHint();
}

function syncKeyOrigin(): void {
  const origin = httpOrigin($("endpoint").value);
  if (keyOrigin && keyOrigin !== origin && $("apiKey").value) {
    $("apiKey").value = "";
    showKey(false);
  }
  keyOrigin = origin;
}

function fillForm(settings: Settings): void {
  baseline = settings;
  showKey(false);
  keyOrigin = httpOrigin(settings.endpoint);
  for (const [key, value] of Object.entries(settings)) {
    if (key === "siteRules") continue;
    const input = form.elements.namedItem(key) as HTMLInputElement | null;
    if (!input) continue;
    if (input.type === "checkbox") input.checked = Boolean(value);
    else input.value = String(value);
  }
  clearModelChoices();
  updateSetupHint();
}

function readForm(): Record<string, unknown> {
  syncKeyOrigin();
  const data: Record<string, unknown> = {};
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (key === "siteRules") continue;
    const input = form.elements.namedItem(key) as HTMLInputElement | null;
    if (!input) continue;
    data[key] = input.type === "checkbox" ? input.checked : input.value;
  }
  return data;
}

function showKey(visible: boolean): void {
  const input = document.getElementById("apiKey") as HTMLInputElement;
  input.type = visible ? "text" : "password";
  $("revealKey").textContent = t(visible ? "concealKey" : "revealKey");
  $("revealKey").setAttribute("aria-pressed", String(visible));
}

function previewEndpoint(): void {
  const endpoint = $("endpoint").value.trim();
  let preview = "";
  if (httpOrigin(endpoint)) {
    const url = new URL(normalizeEndpoint(endpoint, $("protocol").value as Settings["protocol"]));
    preview = "POST " + url.origin + url.pathname;
  }
  $("requestPreview").textContent = preview;
}

function clearModelChoices(): void {
  requestId++;
  $("modelChoices").hidden = true;
  $("modelChoices").replaceChildren();
  $("loadModels").disabled = false;
  const id = $("provider").value as ProviderId;
  const preset = id === "custom" ? null : PROVIDER_PRESETS[id];
  populateDatalist("modelList", preset?.models ?? []);
  $("modelHint").textContent = t("modelHint");
  $("endpointHint").textContent = t(id === "ollama" || id === "lmstudio" ? "localEndpointHint" : "hintEndpoint");
  previewEndpoint();
}

async function onListModels(): Promise<void> {
  syncKeyOrigin();
  const endpoint = $("endpoint").value.trim();
  if (!httpOrigin(endpoint)) { invalid("endpoint", "invalidEndpoint"); return; }
  const id = ++requestId;
  $("loadModels").disabled = true;
  $("modelHint").textContent = t("modelsLoading");
  const settings = { endpoint, protocol: $("protocol").value as Settings["protocol"], apiKey: $("apiKey").value.trim() };
  try {
    const response = await sendToRuntime<{ ok: boolean; models?: string[]; error?: string }>({ type: "LIST_MODELS", settings });
    if (id !== requestId) return;
    if (!response?.ok || !response.models?.length) throw new Error(response?.error || t("modelsEmpty"));
    const models = response.models;
    const choices = $("modelChoices") as HTMLSelectElement;
    populateDatalist("modelList", models);
    choices.replaceChildren(new Option(t("modelChoices"), ""), ...models.map(model => new Option(model, model)));
    if (models.length === 1 && !$("model").value.trim()) $("model").value = models[0];
    choices.value = models.includes($("model").value) ? $("model").value : "";
    choices.hidden = false;
    $("modelHint").textContent = t("modelsReady");
    choices.focus();
  } catch (error) {
    if (id === requestId) $("modelHint").textContent = error instanceof Error ? error.message : t("modelsFailed");
  } finally {
    if (id === requestId) $("loadModels").disabled = false;
  }
}

function invalid(field: string, key: string): false {
  document.querySelector<HTMLButtonElement>('[data-target="access"]')?.click();
  setStatus(t(key), "error");
  $(field).focus();
  return false;
}

function validConnection(): boolean {
  if ($("engine").value !== "model") return true;
  if (!httpOrigin($("endpoint").value)) return invalid("endpoint", "invalidEndpoint");
  if (!$("model").value.trim()) return invalid("model", "modelMissing");
  return true;
}

async function onSave(event: Event): Promise<void> {
  event.preventDefault();
  if (!validConnection()) return;
  $("saveButton").disabled = true;
  try {
    // Use the latest stored values for controls that the user did not change.
    // Connection fields travel as one group, so a stale key cannot cross origins.
    const raw = readForm();
    const next = normalizeSettings(raw);
    const settings = await editSettings(latest => {
      const changes: Record<string, unknown> = {};
      const connection = ["endpoint", "protocol", "provider", "apiKey", "model"] as const;
      for (const name of Object.keys(raw) as (keyof Settings)[]) {
        if (next[name] !== baseline[name]) changes[name] = next[name];
      }
      if (connection.some(name => name in changes)) {
        if (connection.some(name => latest[name] !== baseline[name] && latest[name] !== next[name])) {
          throw new Error(t("serviceChanged"));
        }
        for (const name of connection) changes[name] = next[name];
      }
      return changes;
    });
    currentRules = settings.siteRules;
    fillForm(settings);
    renderRules();
    applyDocTheme(settings.theme);
    setStatus(t("statusSaved"), "success");
  } catch (error) {
    setStatus(error instanceof Error ? error.message : t("toastFailed"), "error");
  } finally { $("saveButton").disabled = false; }
}

async function onTest(): Promise<void> {
  if (!validConnection()) return;
  const test = new AbortController();
  nativeTest?.abort();
  nativeTest = test;
  const button = document.getElementById("testButton") as HTMLButtonElement;
  const settings = normalizeSettings(readForm() as unknown as Partial<Settings>);
  button.disabled = true;
  setStatus(t("statusTesting"), "info");
  try {
    if (settings.engine === "chrome") {
      const sample = languageTag(settings.targetLang) === "en" ? "Bonjour tout le monde." : "Hello, this is a connection test.";
      const result = await nativeTranslate(sample, settings.targetLang, sample.startsWith("Bonjour") ? "fr" : "en", test.signal);
      if (test.signal.aborted) return;
      setStatus(t("testOk", result), "success");
      return;
    }
    const response = await sendToRuntime<{ ok: boolean; result?: string; error?: string }>({
      type: "TEST_CONNECTION",
      settings,
    });
    if (test.signal.aborted) return;
    if (!response?.ok) throw new Error(response?.error || t("toastFailed"));
    setStatus(t("testOk", response.result ?? ""), "success");
  } catch (error) {
    if (!test.signal.aborted) setStatus(error instanceof Error ? error.message : t("toastFailed"), "error");
  } finally {
    if (nativeTest === test) {
      nativeTest = null;
      if (test.signal.aborted) setStatus("", "info");
      button.disabled = false;
    }
  }
}

async function refreshCacheStats(): Promise<void> {
  const statsEl = document.getElementById("cacheStats")!;
  try {
    const response = await sendToRuntime<CacheStatsResponse>({ type: "GET_CACHE_STATS" });
    if (response?.ok) statsEl.textContent = t("cacheStats", [String(response.count), formatBytes(response.bytes)]);
  } catch {
    statsEl.textContent = "";
  }
}

async function onClearCache(): Promise<void> {
  const button = document.getElementById("clearCache") as HTMLButtonElement;
  button.disabled = true;
  try {
    const response = await sendToRuntime<{ ok: boolean }>({ type: "CLEAR_CACHE" });
    if (!response?.ok) throw new Error();
    setStatus(t("cacheCleared"), "success");
  } catch {
    setStatus(t("cacheClearFailed"), "error");
  } finally {
    button.disabled = false;
    void refreshCacheStats();
  }
}

// --- Per-site rules ---

function renderRules(): void {
  const container = document.getElementById("siteRules")!;
  container.innerHTML = "";
  if (!currentRules.length) {
    const empty = document.createElement("div");
    empty.className = "site-empty";
    empty.textContent = t("sitesEmpty");
    container.append(empty);
    return;
  }
  for (const rule of currentRules) {
    const row = document.createElement("div");
    row.className = "site-rule";
    const host = document.createElement("span");
    host.className = "host";
    host.textContent = rule.host;

    const select = document.createElement("select");
    for (const [value, label] of [["auto", t("ruleAuto")], ["always", t("ruleAlways")], ["never", t("ruleNever")]] as const) {
      const opt = new Option(label, value);
      if (value === rule.mode) opt.selected = true;
      select.append(opt);
    }
    select.addEventListener("change", () => {
      void persistRule(rule.host, select.value as SiteRuleMode);
    });

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn secondary small";
    remove.textContent = t("ruleRemove");
    remove.addEventListener("click", () => {
      void persistRule(rule.host, null);
    });

    row.append(host, select, remove);
    container.append(row);
  }
}

function onAddRule(): void {
  const host = $("ruleHost").value.trim();
  if (!host) return;
  const mode = ($("ruleMode").value as SiteRuleMode) || "auto";
  void persistRule(host, mode).then(ok => {
    if (ok && $("ruleHost").value.trim() === host) $("ruleHost").value = "";
  });
}

async function persistRule(host: string, mode: SiteRuleMode | null): Promise<boolean> {
  try {
    const stored = await editSettings(({ siteRules }) => ({
      siteRules: mode ? upsertSiteRule(siteRules, host, mode) : removeSiteRule(siteRules, host),
    }));
    currentRules = stored.siteRules;
    renderRules();
    setStatus(t("ruleSaved"), "success");
    return true;
  } catch (error) {
    renderRules();
    setStatus(error instanceof Error ? error.message : t("toastFailed"), "error");
    return false;
  }
}

// --- Import / export ---

function onExport(): void {
  const includeKey = $("exportKey").checked;
  void loadSettings().then((settings) => {
    const blob = new Blob([JSON.stringify(exportSettings(settings, includeKey), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "lens-settings.json";
    a.click();
    URL.revokeObjectURL(url);
  });
}

async function onImport(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  try {
    const data: unknown = JSON.parse(await file.text());
    const settings = await editSettings(latest => importSettings(data, latest));
    currentRules = settings.siteRules;
    fillForm(settings);
    applyDocTheme(settings.theme);
    renderRules();
    setStatus(t("importOk"), "success");
  } catch {
    setStatus(t("importFail"), "error");
  }
}

// --- Helpers ---

function updateSetupHint(): void {
  const model = $("engine").value === "model";
  $("setupHint").hidden = model;
  $("setupHint").textContent = t("setupHint");
  $("modelFields").hidden = !model;
  $("endpoint").disabled = !model;
  if (!model) {
    showKey(false);
    clearModelChoices();
  }
}

function applyDocTheme(theme: ThemeMode): void {
  const root = document.documentElement;
  if (theme === "light" || theme === "dark") root.setAttribute("data-theme", theme);
  else root.removeAttribute("data-theme");
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function setStatus(message: string, tone: "info" | "success" | "error"): void {
  statusEl.textContent = message;
  statusEl.dataset.tone = tone;
}

/**
 * 左侧导航切面板。
 *
 * 分区只是显示层的事 —— 所有 input 仍在同一个 <form> 里，
 * fillForm / readForm 不受影响（隐藏的面板里的字段照样被读写）。
 */
const NAV_KEY = "lensOptionsTab";

function setupNav(): void {
  const nav = document.getElementById("sideNav");
  if (!nav) return;
  const items = [...nav.querySelectorAll<HTMLButtonElement>(".nav-item")];
  const panels = [...document.querySelectorAll<HTMLElement>(".panel")];

  const show = (target: string): void => {
    const hit = panels.some((p) => p.dataset.panel === target);
    const id = hit ? target : (items[0]?.dataset.target ?? "");
    for (const p of panels) p.classList.toggle("is-active", p.dataset.panel === id);
    for (const b of items) b.setAttribute("aria-current", String(b.dataset.target === id));
    try {
      sessionStorage.setItem(NAV_KEY, id);
    } catch {
      /* 隐私模式下可能不可用 */
    }
  };

  for (const b of items) {
    b.addEventListener("click", () => show(b.dataset.target ?? ""));
  }
  let initial = "";
  try {
    initial = sessionStorage.getItem(NAV_KEY) ?? "";
  } catch {
    /* ignore */
  }
  show(initial || (items[0]?.dataset.target ?? ""));
}
