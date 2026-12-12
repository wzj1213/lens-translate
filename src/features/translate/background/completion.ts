import { t } from "@shared/i18n";
import { extractTextContent } from "@shared/looseJson";
import { BatchOutputError, embeddedFailure } from "./apiError";

interface Completion {
  choices?: Array<{
    delta?: { content?: unknown };
    message?: { refusal?: string };
    finish_reason?: string;
    text?: string;
  }>;
  type?: string;
  delta?: { text?: string; type?: string; stop_reason?: string };
  stop_reason?: string;
  error?: string | { message?: string; type?: string; code?: string };
}

function checkResponse(data: Completion, apiKey: string): void {
  const error = data?.error;
  if (error || data?.type === "error") {
    const detail = typeof error === "string" ? error : error?.message;
    const code = typeof error === "object" ? [error?.code, error?.type].join(" ") : "";
    throw embeddedFailure(code, typeof detail === "string" ? detail : undefined, apiKey);
  }
  const choice = data?.choices?.[0];
  const reason = choice?.finish_reason ?? data?.delta?.stop_reason ?? data?.stop_reason;
  if (reason === "length" || reason === "max_tokens" || reason === "model_context_window_exceeded") {
    throw new BatchOutputError(t("errTruncated"));
  }
  if (choice?.message?.refusal || reason === "content_filter" || reason === "refusal") {
    throw new Error(t("errRefused"));
  }
}

function parse(text: string): Completion {
  try { return JSON.parse(text); }
  catch { throw new Error(t("errStream")); }
}

/**
 * Accept a streamed chat completion or buffered JSON, including proxies that
 * label either format as text/plain. Never treat an error frame as a success.
 */
export async function readCompletion(
  response: Response,
  apiKey: string,
  onDelta: (chunk: string) => void = () => {},
): Promise<string> {
  const buffered = (data: Completion): string => {
    checkResponse(data, apiKey);
    const text = extractTextContent(data).trim();
    if (text) onDelta(text);
    return text;
  };
  if (!response.body) return buffered(await response.json());

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let full = "";
  let pending = "";
  let format: "stream" | "json" | undefined;
  let event = "";
  let parts: string[] = [];

  function emit(): boolean {
    const payload = parts.join("\n").trim();
    parts = [];
    const isError = event === "error";
    event = "";
    if (!payload) {
      if (isError) throw new Error(t("errStream"));
      return false;
    }
    if (payload === "[DONE]") return true;
    const data = parse(payload);
    checkResponse(data, apiKey);
    if (isError) throw new Error(t("errStream"));
    if (data?.type === "message_stop") return true;
    const choice = data?.choices?.[0];
    const chunk = data?.delta?.type === "text_delta" ? data.delta.text :
      choice?.delta?.content ?? choice?.text ?? (choice?.message ? extractTextContent(data) : "");
    if (typeof chunk === "string" && chunk) {
      full += chunk;
      onDelta(chunk);
    }
    return false;
  }

  function line(raw: string): boolean {
    const value = raw.trim();
    if (!value) return emit();
    if (value.startsWith("event:")) event = value.slice(6).trim();
    if (!value.startsWith("data:")) return false;
    // A few compatible servers separate complete JSON frames with a single
    // newline. Preserve valid multiline SSE events when a frame spans lines.
    if (parts.length) {
      let complete = false;
      try { JSON.parse(parts.join("\n")); complete = true; } catch { /* another data line follows */ }
      if (complete && emit()) return true;
    }
    parts.push(value.slice(5).trimStart());
    return false;
  }

  let eof = false;
  try {
    while (!eof) {
      const { done, value } = await reader.read();
      eof = done;
      // Ordinary replies are a few KB. Do not retain unbounded gateway pages,
      // malformed JSON or streams of keepalives until the request expires.
      bytes += value?.byteLength ?? 0;
      if (bytes > 4 * 1024 * 1024) throw new Error(t("errStream"));
      pending += decoder.decode(value, { stream: !done });
      if (!format && pending.trimStart()) {
        if (pending.trimStart().startsWith("<")) throw new Error(t("errStream"));
        format = /^[\[{"]/.test(pending.trimStart()) ? "json" : "stream";
      }
      if (format !== "stream") continue;
      let start = 0;
      for (let i = 0; i < pending.length; i++) {
        const ch = pending[i];
        if (ch !== "\n" && ch !== "\r") continue;
        if (!done && ch === "\r" && i === pending.length - 1) break;
        if (line(pending.slice(start, i))) return full.trim();
        if (ch === "\r" && pending[i + 1] === "\n") i++;
        start = i + 1;
      }
      pending = pending.slice(start);
    }
    if (format === "json") return buffered(parse(pending));
    if (pending) line(pending);
    emit();
    return full.trim();
  } finally {
    if (!eof) void reader.cancel?.().catch(() => {});
    reader.releaseLock();
  }
}
