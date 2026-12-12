import { t } from "./i18n";
import { sendToRuntime } from "./messaging";
import type { PageAction, PageSettings } from "./types";

export async function getPageSettings(action: PageAction = "read"): Promise<PageSettings> {
  const response = await sendToRuntime<{ ok: boolean; settings?: PageSettings }>({ type: "PAGE_SETTINGS", action });
  if (!response?.ok || !response.settings) throw new Error(t("toastContextInvalid"));
  return response.settings;
}
