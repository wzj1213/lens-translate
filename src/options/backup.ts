import { DEFAULT_SETTINGS } from "@shared/constants";
import { httpOrigin } from "@shared/endpoint";
import { normalizeSettings } from "@shared/settings";
import type { Settings } from "@shared/types";

export const MAX_BACKUP_BYTES = 4 * 1024 * 1024;

/** Keep API version / region settings, but never carry URL credentials in a public backup. */
function publicEndpoint(settings: Settings): string {
  if (!httpOrigin(settings.endpoint)) return "";
  const url = new URL(settings.endpoint);
  url.hash = "";
  for (const [name, value] of [...url.searchParams]) {
    if (/(key|token|secret|pass(word)?|auth|signature|credential|^sig$)/i.test(name) ||
        (settings.apiKey && value.includes(settings.apiKey))) url.searchParams.delete(name);
  }
  try {
    if (settings.apiKey && decodeURIComponent(url.pathname).includes(settings.apiKey)) return url.origin;
  } catch { return url.origin; }
  return url.href;
}

export function exportSettings(settings: Settings, includeKey: boolean): Partial<Settings> {
  const backup: Partial<Settings> = { ...settings };
  if (!includeKey) {
    delete backup.apiKey;
    backup.endpoint = publicEndpoint(settings);
  }
  return backup;
}

export function importSettings(value: unknown, current: Settings): Settings {
  const invalid = () => new Error("Invalid settings file");
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      !["endpoint", "engine", "targetLang", "siteRules", "selectionToolbarRules"].some(key => Object.hasOwn(value, key))) {
    throw invalid();
  }
  for (const [key, initial] of Object.entries(DEFAULT_SETTINGS)) {
    if (!Object.hasOwn(value, key)) continue;
    const field = (value as Record<string, unknown>)[key];
    if (Array.isArray(initial) ? !Array.isArray(field) : typeof initial !== typeof field) throw invalid();
  }
  const raw = value as Partial<Settings>;
  const settings = normalizeSettings(raw);
  const origin = httpOrigin(settings.endpoint);
  if ((settings.endpoint && !origin) || (settings.engine === "model" && (!origin || !settings.model))) throw invalid();
  if (raw.siteRules && raw.siteRules.length !== settings.siteRules.length) throw invalid();
  if (raw.selectionToolbarRules && raw.selectionToolbarRules.length !== settings.selectionToolbarRules.length) throw invalid();
  for (const key of ["engine", "protocol", "provider", "displayMode", "theme", "hoverKey", "translationColor"] as const) {
    if (key in raw && raw[key] !== settings[key]) throw invalid();
  }
  if (!Object.hasOwn(value, "apiKey") && origin && origin === httpOrigin(current.endpoint)) {
    settings.apiKey = current.apiKey;
  }
  return settings;
}
