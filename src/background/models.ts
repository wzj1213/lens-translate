import { normalizeEndpoint, validateEndpointUrl } from "@shared/endpoint";
import { readLimitedText } from "@shared/responseText";
import { t } from "@shared/i18n";
import type { Settings } from "@shared/types";
import { toApiError } from "@features/translate/background/apiError";
import { authHeaders } from "@features/translate/background/translator";

type Connection = Pick<Settings, "protocol" | "endpoint" | "apiKey">;

export function modelListUrl(settings: Connection): string {
  const endpoint = normalizeEndpoint(settings.endpoint, settings.protocol);
  const check = validateEndpointUrl(endpoint, { allowPrivate: true });
  if (!check.ok) throw new Error(t("invalidEndpoint"));
  const url = check.url;
  url.pathname = url.pathname.replace(/\/(?:chat\/completions|messages)$/i, "/models");
  return url.href;
}

/** Only run on an explicit request from Settings. No page content is included. */
export async function listModels(settings: Connection): Promise<string[]> {
  const url = modelListUrl(settings);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const headers = authHeaders(settings);
    delete headers["Content-Type"];
    const response = await fetch(url, {
      method: "GET", headers, credentials: "omit", redirect: "error", signal: controller.signal,
      cache: "no-store", referrerPolicy: "no-referrer",
    });
    if (!response.ok) throw await toApiError(response, url, settings.apiKey);
    const data = JSON.parse(await readLimitedText(response, 4 * 1024 * 1024)) as { data?: unknown; models?: unknown };
    const rows: unknown[] = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
    const models = new Set<string>();
    for (const row of rows) {
      const item = row as { id?: unknown; name?: unknown };
      const id = typeof row === "string" ? row : item?.id ?? item?.name;
      if (typeof id !== "string" || !id.trim() || id.length > 250 || /[\r\n]/.test(id)) continue;
      models.add(id.trim());
      if (models.size >= 1000) break;
    }
    if (!models.size) throw new Error(t("modelsEmpty"));
    return [...models].sort((a, b) => a.localeCompare(b));
  } catch (error) {
    if (controller.signal.aborted || error instanceof TypeError || error instanceof SyntaxError || error instanceof RangeError) {
      throw new Error(t("modelsFailed"));
    }
    throw error;
  } finally { clearTimeout(timeout); }
}
