import { selectionModeFor } from "@shared/selectionRules";
import { isAutoOnFor, setAutoForHost } from "@shared/siteRules";
import { editSettings, loadSettings, publicSettings } from "@shared/settings";
import type { PageAction, PageSettings, Settings } from "@shared/types";

const POSITION_KEY = "lensBubblePos";

export async function pageSettings(settings: Settings, url: string): Promise<PageSettings> {
  const { hostname } = new URL(url);
  // Compare the service and glossary across updates without exposing either.
  const identity = JSON.stringify([settings.endpoint, settings.protocol, settings.glossary, settings.maskSensitive, settings.includeContext]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  return {
    ...publicSettings(settings),
    serviceId: [...new Uint8Array(digest)].map(n => n.toString(16).padStart(2, "0")).join(""),
    engine: settings.engine,
    hoverKey: settings.hoverKey,
    writingLang: settings.writingLang,
    consistentTerms: settings.consistentTerms,
    reviewOcr: settings.reviewOcr,
    auto: isAutoOnFor(settings, hostname),
    selectionMode: selectionModeFor(settings, url),
  };
}

// The sender owns exactly one host. Never accept a settings object or host from a page.
export async function pageAction(action: PageAction, url: string): Promise<PageSettings> {
  const { hostname, protocol } = new URL(url);
  if (action === "read") return pageSettings(await loadSettings(), url);
  if (protocol !== "http:" && protocol !== "https:") throw new Error("Invalid page");
  const next = await editSettings(settings => {
    switch (action) {
      case "toggle-auto":
        return { siteRules: setAutoForHost(settings, hostname, !isAutoOnFor(settings, hostname)) };
      case "toggle-display":
        return { displayMode: settings.displayMode === "bilingual" ? "replace" : "bilingual" };
      case "hide-bubble":
        return { floatingBubbleEnabled: false };
      default: throw new Error("Unknown action");
    }
  });
  return pageSettings(next, url);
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
