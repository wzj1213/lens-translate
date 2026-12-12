import { listModels } from "./models";
import { bubblePosition, pageAction } from "./pageSettings";
import { SETTINGS_KEY } from "@shared/constants";
import { containsContact, contextPrefix } from "@shared/privacy";
import { translatePassage } from "@shared/passage";
import { claimImage, forgetImage, openImage } from "./imageMenu";
import { createCacheKey } from "@shared/cacheKey";
import { normalizeEndpoint, validateEndpointUrl } from "@shared/endpoint";
import { t } from "@shared/i18n";
import { sendCommandToTab, SELECTION_PORT_NAME, SESSION_PORT_NAME } from "@shared/messaging";
import { loadSettings, normalizeSettings } from "@shared/settings";
import type {
  ContentCommand,
  RuntimeRequest,
  SelectionInbound,
  PageContext,
  SelectionOutbound,
  Settings,
} from "@shared/types";
import { normalizeText, toUserMessage } from "@shared/util";
import { pageFailure, sanitizeSecrets } from "@features/translate/background/apiError";
import { PersistentCache } from "@features/translate/background/persistentCache";
import { clearDocumentGuides, pageContextOf, TranslationSession } from "@features/translate/background/sessionManager";
import { requestTranslation, requestTranslationStream } from "@features/translate/background/translator";

const DAY_MS = 24 * 60 * 60 * 1000;
const cache = new PersistentCache({ maxEntries: 8000 });
const sessions = new Map<string, TranslationSession>();

const COMMAND_MAP: Record<string, ContentCommand> = {
  "toggle-translate-page": "TOGGLE_PAGE",
  "translate-selection": "TRANSLATE_SELECTION",
  "toggle-auto-translate": "TOGGLE_AUTO",
  "translate-input": "TRANSLATE_INPUT",
  "restore-original": "RESTORE_ORIGINAL",
  "show-selection-toolbar": "SHOW_SELECTION_TOOLBAR",
};

// Content scripts receive only the settings for their own page via messages.
void chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes[SETTINGS_KEY]) return;
  const settings = normalizeSettings(changes[SETTINGS_KEY].newValue);
  const previous = normalizeSettings(changes[SETTINGS_KEY].oldValue);
  if (previous.theme !== settings.theme || previous.targetLang !== settings.targetLang) {
    void chrome.runtime.sendMessage({ type: "READER_SETTINGS_CHANGED" }).catch(() => { /* no reader open */ });
  }
  if (previous.cacheEnabled && !settings.cacheEnabled) cache.invalidateWrites();
  if (previous.apiKey !== settings.apiKey || !settings.consistentTerms || settings.maskSensitive !== previous.maskSensitive) {
    clearDocumentGuides();
  }
  cache.setMaxEntries(settings.cacheMaxEntries);
  cache.scheduleSweep(settings.cacheTtlDays * DAY_MS);
  void chrome.tabs.query({ url: ["http://*/*", "https://*/*"] }).then(tabs => {
    for (const tab of tabs) if (tab.id != null && !tab.discarded) void dispatchToTab(tab.id, "REFRESH_SETTINGS");
  });
});

// --- Context menus ---

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "lens-image", title: t("imageMenu"), contexts: ["image"] });
    chrome.contextMenus.create({ id: "lens-write", title: t("cmdInput"), contexts: ["editable"] });
    chrome.contextMenus.create({ id: "lens-undo", title: t("undoWriting"), contexts: ["editable"] });
    chrome.contextMenus.create({ id: "lens-page", title: t("cmdTogglePage"), contexts: ["page"] });
    chrome.contextMenus.create({
      id: "lens-selection",
      title: t("cmdSelection"),
      contexts: ["selection"],
    });
    chrome.contextMenus.create({
      id: "lens-selection-toolbar",
      title: t("cmdSelectionToolbar"),
      contexts: ["selection"],
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  if (info.menuItemId === "lens-image") {
    void openImage(info, tab).catch(error => console.warn("Could not open image reader", error));
    return;
  }
  const command = ({
    "lens-write": "TRANSLATE_INPUT",
    "lens-undo": "UNDO_INPUT",
    "lens-page": "TOGGLE_PAGE",
    "lens-selection": "TRANSLATE_SELECTION",
    "lens-selection-toolbar": "SHOW_SELECTION_TOOLBAR",
  } as Record<string, ContentCommand>)[info.menuItemId];
  if (command) void dispatchToTab(tab.id, command);
});

chrome.tabs.onRemoved.addListener(id => { void forgetImage(id); });

// --- Keyboard shortcuts ---

chrome.commands.onCommand.addListener((name) => {
  const command = COMMAND_MAP[name];
  if (!command) return;
  chrome.tabs.query({ active: true, currentWindow: true }).then((tabs) => {
    const tabId = tabs[0]?.id;
    if (tabId) void dispatchToTab(tabId, command);
  });
});

async function dispatchToTab(tabId: number, command: ContentCommand): Promise<void> {
  try {
    await sendCommandToTab(tabId, command);
  } catch {
    // Content scripts are absent on chrome:// pages, the Web Store, and PDFs.
  }
}

// --- One-shot messages (options / popup / content bubble) ---

chrome.runtime.onMessage.addListener((message: RuntimeRequest, sender, sendResponse) => {
  if (message?.type === "PAGE_SETTINGS") {
    pageAction(message.action, sender.url ?? sender.tab?.url ?? "")
      .then(settings => sendResponse({ ok: true, settings }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === "BUBBLE_POSITION") {
    bubblePosition(message.position).then(sendResponse).catch(() => sendResponse(null));
    return true;
  }
  // Cache controls and connection tests belong to extension pages only.
  if (!sender.url?.startsWith(chrome.runtime.getURL(""))) return false;
  if (message?.type === "CLAIM_IMAGE") {
    claimImage(message.key, message.id).then(ok => sendResponse({ ok })).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === "LIST_MODELS") {
    listModels(message.settings)
      .then(models => sendResponse({ ok: true, models }))
      .catch(error => sendResponse({ ok: false, error: sanitizeSecrets(toUserMessage(error), message.settings.apiKey, message.settings.endpoint) }));
    return true;
  }
  if (message?.type === "TEST_CONNECTION") {
    testConnection(message.settings)
      .then((result) => sendResponse({ ok: true, result }))
      .catch(error => sendResponse({ ok: false, error: error instanceof TypeError ? t("errNetwork") :
        sanitizeSecrets(toUserMessage(error), message.settings.apiKey, message.settings.endpoint) }));
    return true;
  }
  if (message?.type === "GET_CACHE_STATS") {
    cache.stats()
      .then((stats) => sendResponse({ ok: true, ...stats }))
      .catch((error) => sendResponse({ ok: false, error: toUserMessage(error) }));
    return true;
  }
  if (message?.type === "CLEAR_CACHE") {
    clearDocumentGuides();
    cache.clear()
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: toUserMessage(error) }));
    return true;
  }
  return false;
});

async function testConnection(overrides: Partial<Settings>): Promise<string> {
  const settings = normalizeSettings(overrides);
  if (!settings.endpoint) throw new Error(t("toastNeedConfig"));
  if (!settings.model) throw new Error(t("toastNeedConfig"));

  const check = validateEndpointUrl(normalizeEndpoint(settings.endpoint, settings.protocol), { allowPrivate: true });
  if (!check.ok) throw new Error(check.reason);

  const items = await requestTranslation(
    [{ id: "test", text: "Hello, this is a connection test." }],
    settings,
    new AbortController().signal,
  );
  return items[0]?.translated ?? "";
}

// --- Ports: page sessions + streaming selection ---

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === SESSION_PORT_NAME) {
    handleSessionPort(port);
  } else if (port.name === SELECTION_PORT_NAME) {
    handleSelectionPort(port);
  }
});

function handleSessionPort(port: chrome.runtime.Port): void {
  const session = new TranslationSession(port, cache);
  sessions.set(session.id, session);

  port.onMessage.addListener((message) => {
    if (message?.type === "START_TRANSLATION") {
      session.start(message.segments ?? [], typeof message.sample === "string" ? message.sample : "").catch((error) => {
        try {
          port.postMessage({ type: "FATAL_ERROR", message: pageFailure(error) });
        } catch {
          /* tab gone */
        }
      });
    } else if (message?.type === "APPEND_SEGMENTS") {
      session.append(message.segments ?? []);
    } else if (message?.type === "CANCEL_TRANSLATION") {
      session.cancel("User cancelled");
    }
  });

  port.onDisconnect.addListener(() => {
    session.cancel("Port disconnected");
    sessions.delete(session.id);
  });
}

function handleSelectionPort(port: chrome.runtime.Port): void {
  const controller = new AbortController();
  const context = pageContextOf(port);
  let active = false;

  port.onMessage.addListener((message: SelectionInbound) => {
    if (message?.type !== "TRANSLATE" || active) return;
    active = true;
    void runSelection(port, message, controller.signal, context).finally(() => {
      active = false;
    });
  });

  port.onDisconnect.addListener(() => controller.abort());
}

async function runSelection(
  port: chrome.runtime.Port,
  request: SelectionInbound,
  signal: AbortSignal,
  context: PageContext,
): Promise<void> {
  const send = (message: SelectionOutbound) => {
    try {
      port.postMessage(message);
    } catch {
      /* panel closed */
    }
  };
  try {
    const epoch = cache.generation;
    const settings = await loadSettings();
    const text = String(request.text ?? "").replace(/\r\n?/g, "\n").trim();
    if (request.targetLang) settings.targetLang = String(request.targetLang).slice(0, 80);
    if (!settings.includeContext) context = { title: "", host: "" };
    else if (request.sentence) context = { ...context, sentence: contextPrefix(normalizeText(String(request.sentence)), 650) };
    if (settings.engine !== "model" || !settings.endpoint || !settings.model) throw new Error(t("toastNeedConfig"));
    if (!text) throw new Error(t("toastNoText"));

    cache.setMaxEntries(settings.cacheMaxEntries);
    const keyInput = {
      endpoint: settings.endpoint,
      protocol: settings.protocol,
      model: settings.model,
      targetLang: settings.targetLang,
      glossary: settings.glossary,
      maskSensitive: settings.maskSensitive,
      context: JSON.stringify({ ...context, task: "text" }),
      multiline: true,
    };
    const cacheable = settings.cacheEnabled && !(settings.maskSensitive && containsContact(text + "\n" + (context.sentence ?? "")));
    const cacheKey = cacheable ? await createCacheKey(keyInput, text) : "";

    if (cacheKey) {
      const cached = await cache.getMany([cacheKey], settings.cacheTtlDays * DAY_MS);
      const hit = cached.get(cacheKey);
      if (hit) {
        send({ type: "DONE", translated: hit, fromCache: true });
        return;
      }
    }

    const delta = (chunk: string) => { if (!signal.aborted) send({ type: "DELTA", chunk }); };
    const translated = await translatePassage(text, Math.min(4000, settings.batchMaxChars),
      part => requestTranslationStream(part, settings, signal, delta, context), signal, delta);
    if (!translated) throw new Error(t("toastFailed"));

    if (cacheKey && !signal.aborted && (!settings.maskSensitive || !containsContact(translated))) {
      void cache.setMany([{ key: cacheKey, translated }], settings.cacheTtlDays * DAY_MS, epoch);
    }
    send({ type: "DONE", translated, fromCache: false });
  } catch (error) {
    if (signal.aborted) return;
    const status = (error as { status?: number })?.status;
    send({ type: "ERROR", message: pageFailure(error), status: typeof status === "number" ? status : undefined });
  }
}
