import { applyDocTheme } from "@shared/theme";
import { languageTag, nativeTranslate } from "@shared/nativeTranslator";
import { DEFAULT_SETTINGS, PROVIDER_PRESETS, TARGET_LANGUAGES } from "@shared/constants";
import { applyI18n, t } from "@shared/i18n";
import { httpOrigin, normalizeEndpoint } from "@shared/endpoint";
import { MAX_BACKUP_BYTES, exportSettings, importSettings } from "./backup";
import { sendToRuntime } from "@shared/messaging";
import { editSettings, loadSettings, normalizeSettings } from "@shared/settings";
import { setupSites } from "./sites";
import type { CacheStatsResponse, ProviderId, Settings, ThemeMode } from "@shared/types";

const form = document.getElementById("settingsForm") as HTMLFormElement;
const statusEl = document.getElementById("status") as HTMLElement;
let renderSites: ReturnType<typeof setupSites>;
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
  if (document.documentElement.lang.toLowerCase().startsWith("zh")) {
    const guide = document.getElementById("helpGuide") as HTMLAnchorElement;
    guide.href = guide.href.replace("README.en.md", "README.md");
  }
  populateProviders();
  populateDatalist("langList", TARGET_LANGUAGES);

  const settings = await loadSettings();
  renderSites = setupSites(settings, setStatus);
  fillForm(settings);
  applyDocTheme(settings.theme);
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
  document.getElementById("exportBtn")!.addEventListener("click", onExport);
  document.getElementById("importBtn")!.addEventListener("click", () => $("importFile").click());
  $("importFile").addEventListener("change", onImport);
  $("applyImport").addEventListener("click", applyImport);
  $("cancelImport").addEventListener("click", hidePreview);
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
  if (keyOrigin !== origin && $("apiKey").value) {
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
    fillForm(settings);
    renderSites(settings);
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

// --- Import / export ---

async function onExport(): Promise<void> {
  const includeKey = $("exportKey").checked;
  $("exportKey").checked = false;
  try {
    const settings = exportSettings(await loadSettings(), includeKey);
    const blob = new Blob([JSON.stringify(settings, null, 2)], { type: "application/json" });
    if (blob.size > MAX_BACKUP_BYTES) { setStatus(t("largeBackup"), "error"); return; }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "lens-settings.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    setStatus(t("exportFail"), "error");
  }
}

let pendingBackup: unknown;
let previewGeneration = 0;
function hidePreview(): void {
  previewGeneration++;
  pendingBackup = undefined;
  $("backupPreview").hidden = true;
}

async function onImport(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  hidePreview();
  const generation = previewGeneration;
  if (file.size > MAX_BACKUP_BYTES) { setStatus(t("largeBackup"), "error"); return; }
  try {
    const data: unknown = JSON.parse((await file.text()).replace(/^\uFEFF/, ""));
    const current = await loadSettings();
    if (generation !== previewGeneration) return;
    const settings = importSettings(data, current);
    pendingBackup = data;
    $("previewEngine").textContent = t(settings.engine === "chrome" ? "useNative" : "useModel");
    $("previewService").textContent = httpOrigin(settings.endpoint) || "—";
    $("previewKey").textContent = t(!settings.apiKey ? "previewNoKey" :
      Object.hasOwn(data as object, "apiKey") ? "previewUseKey" : "previewKeepKey");
    $("previewAuto").textContent = t(settings.autoTranslateEnabled ? "previewOn" : "previewOff");
    const siteCount = settings.siteRules.length + settings.selectionToolbarRules.length;
    const always = settings.siteRules.filter(rule => rule.mode === "always").map(rule => rule.host);
    $("previewSites").textContent = String(siteCount) + (always.length ? " · " + t("ruleAlways") + " · " + always.join(", ") : "");
    $("backupPreview").hidden = false;
    $("cancelImport").focus();
    setStatus("", "info");
  } catch {
    if (generation === previewGeneration) setStatus(t("importFail"), "error");
  }
}

async function applyImport(): Promise<void> {
  if (!pendingBackup) return;
  const data = pendingBackup;
  hidePreview();
  try {
    const settings = await editSettings(latest => importSettings(data, latest));
    fillForm(settings);
    applyDocTheme(settings.theme);
    renderSites(settings);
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
    b.addEventListener("click", () => {
      show(b.dataset.target ?? "");
      if (window.scrollY > 0) window.scrollTo(0, 0);
    });
  }
  document.querySelectorAll<HTMLButtonElement>("[data-jump]").forEach(button => {
    button.addEventListener("click", () => {
      const target = items.find(item => item.dataset.target === button.dataset.jump);
      target?.click();
      target?.focus();
    });
  });
  if (location.hash === "#targetLang") {
    show("translate");
    history.replaceState(null, "", location.pathname + location.search);
    $("targetLang").focus();
    $("targetLang").select();
    return;
  }
  let initial = "";
  try {
    initial = sessionStorage.getItem(NAV_KEY) ?? "";
  } catch {
    /* ignore */
  }
  show(initial || (items[0]?.dataset.target ?? ""));
}
