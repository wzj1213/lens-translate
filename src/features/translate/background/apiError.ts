import { sensitiveParameter } from "@shared/endpoint";
import { t } from "@shared/i18n";
import { toUserMessage, trimErrorText } from "@shared/util";

export interface ApiError extends Error {
  status?: number;
  retryAfter?: string | null;
  retryable?: boolean;
}

/** A smaller group can fit an output limit or simplify malformed batch JSON. */
export class BatchOutputError extends Error {}

/** A provider returned a successful HTTP status but described a failure in the body. */
export function embeddedFailure(code: string, detail: string | undefined, apiKey: string): ApiError {
  const error: ApiError = new Error(detail ? sanitizeSecrets(detail, apiKey).slice(0, 300) : t("errStream"));
  if (/invalid_api_key|authentication_error|unauthorized/i.test(code)) error.status = 401;
  else if (/insufficient_quota|billing_error/i.test(code)) error.status = 402;
  else if (/permission_error|forbidden/i.test(code)) error.status = 403;
  else if (/model_not_found/i.test(code)) error.status = 404;
  else if (/rate_limit|too_many_requests/i.test(code)) error.status = 429;
  else error.retryable = /overloaded|server_error|temporarily_unavailable/i.test(code);
  return error;
}

export interface ParsedApiError {
  message: string;
  type: string;
  raw: string;
}

/** Page elements are readable by the host site. Never send provider diagnostics there. */
export function pageFailure(reason: unknown): string {
  const status = (reason as ApiError | null)?.status;
  if (typeof status === "number" && Number.isInteger(status)) {
    const hint = status === 401 || status === 403 ? t("errAuth") :
      status === 402 ? t("errBalance") :
      status === 429 ? t("errRateLimit") :
      status >= 500 ? t("errServer") : t("errEndpoint");
    return "HTTP " + status + " — " + hint;
  }
  if (reason instanceof TypeError) return t("errNetwork");
  const message = toUserMessage(reason);
  const allowed = [t("errTimeout"), t("errStream"), t("errTruncated"), t("errRefused"),
    t("errBatchFormat"), t("toastNeedConfig"), t("toastNoText"), t("invalidEndpoint")];
  return allowed.includes(message) ? message : t("errServer");
}

/** Detailed diagnostics stay in the extension's settings page. Redact before truncating. */
export function sanitizeSecrets(text: string, apiKey?: string, endpoint?: string): string {
  let out = String(text ?? "");
  const redact = (value: string) => {
    if (!value) return;
    out = out.split(value).join("[redacted]");
    try { out = out.split(encodeURIComponent(value)).join("[redacted]"); }
    catch { /* a malformed key can contain an unpaired surrogate */ }
  };
  if (apiKey) redact(apiKey);
  if (endpoint) {
    try {
      for (const [name, value] of new URL(endpoint).searchParams) {
        if (sensitiveParameter(name)) redact(value);
      }
    } catch { /* Invalid endpoints are rejected before fetch. */ }
  }
  out = out.replace(/Bearer\s+[^\s,"']+/gi, "Bearer [redacted]");
  out = out.replace(/sk-[A-Za-z0-9_\-]{6,}/g, "sk-[redacted]");
  return out;
}

async function readErrorBody(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > 32 * 1024) {
        void reader.cancel().catch(() => {});
        return "";
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally { reader.releaseLock(); }
}

export async function readApiError(response: Response): Promise<ParsedApiError> {
  const text = await readErrorBody(response).catch(() => "");
  if (!text || /^\s*</.test(text)) return { message: "", type: "", raw: "" };
  try {
    const parsed = JSON.parse(text);
    const payload = parsed.error || parsed;
    return {
      message: String(payload.message || payload.error || text),
      type: String(payload.type || payload.code || ""),
      raw: text,
    };
  } catch {
    return { message: text, type: "", raw: text };
  }
}

function isKimiCodingAccessError(apiError: ParsedApiError, endpoint: string): boolean {
  const blob = `${apiError.message} ${apiError.type} ${endpoint}`.toLowerCase();
  return (
    blob.includes("kimi for coding") ||
    blob.includes("access_terminated_error") ||
    blob.includes("api.kimi.com/coding")
  );
}

export function formatApiError(
  status: number,
  apiError: ParsedApiError,
  endpoint: string,
  apiKey?: string,
): string {
  if (isKimiCodingAccessError(apiError, endpoint)) {
    return t("errKimiCoding") !== "errKimiCoding"
      ? t("errKimiCoding")
      : "This endpoint/model is Kimi Code (coding agents only). Use the Moonshot Open Platform base URL (e.g. https://api.moonshot.cn/v1) and a matching key.";
  }
  const detail = trimErrorText(sanitizeSecrets(apiError.message || apiError.raw, apiKey, endpoint));
  return `HTTP ${status}${detail ? ` — ${detail}` : ""}`;
}

/** Build a rich Error (with status/retryAfter) from a non-OK response. */
export async function toApiError(response: Response, endpoint: string, apiKey?: string): Promise<ApiError> {
  const parsed = await readApiError(response);
  const error = new Error(formatApiError(response.status, parsed, endpoint, apiKey)) as ApiError;
  error.status = response.status;
  error.retryAfter = response.headers.get("retry-after");
  return error;
}
