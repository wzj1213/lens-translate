import { selectionModeFor } from "@shared/selectionRules";
import { isAutoOnFor, setAutoForHost } from "@shared/siteRules";
import { loadSettings, publicSettings, saveSettings } from "@shared/settings";
import type { PageAction, PageSettings, Settings } from "@shared/types";

const POSITION_KEY = "lensBubblePos";

export async function pageSettings(settings: Settings, url: string): Promise<PageSettings> {
  const { hostname } = new URL(url);
  // Compare the service and glossary across updates without exposing either.
  const identity = JSON.stringify([settings.endpoint, settings.protocol, settings.glossary, settings.maskSensitive]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  return {
    ...publicSettings(settings),
    serviceId: [...new Uint8Array(digest)].map(n => n.toString(16).padStart(2, "0")).join(""),
    engine: settings.engine,
    hoverKey: settings.hoverKey,
    writingLang: settings.writingLang,
    consistentTerms: settings.consistentTerms,
    auto: isAutoOnFor(settings, hostname),
    selectionMode: selectionModeFor(settings, url),
  };
}

let edits = Promise.resolve();

/** The sender owns exactly one host. Never accept a settings object or host from a page. */
export function pageAction(action: PageAction, url: string): Promise<PageSettings> {
  const task = edits.then(async () => {
    const { hostname, protocol } = new URL(url);
    const settings = await loadSettings();
    if (action !== "read") {
      if (protocol !== "http:" && protocol !== "https:") throw new Error("Invalid page");
      switch (action) {
        case "toggle-auto":
          settings.siteRules = setAutoForHost(settings, hostname, !isAutoOnFor(settings, hostname));
          break;
        case "toggle-display":
          settings.displayMode = settings.displayMode === "bilingual" ? "replace" : "bilingual";
          break;
        case "hide-bubble":
          settings.floatingBubbleEnabled = false;
          break;
        default: throw new Error("Unknown action");
      }
      await saveSettings(settings);
    }
    return pageSettings(settings, url);
  });
  if (action !== "read") edits = task.then(() => {}, () => {});
  return task;
}

export async function bubblePosition(value?: { x: number; y: number }) {
  if (value) {
    if (!Number.isFinite(value.x) || !Number.isFinite(value.y)) throw new Error("Invalid position");
    await chrome.storage.local.set({ [POSITION_KEY]: { x: value.x, y: value.y } });
    return null;
  }
  const pos = (await chrome.storage.local.get(POSITION_KEY))[POSITION_KEY];
  return Number.isFinite(pos?.x) && Number.isFinite(pos?.y) ? { x: pos.x, y: pos.y } : null;
}
