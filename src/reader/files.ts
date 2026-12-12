import { t } from "@shared/i18n";

export function byteLimit(pdf: boolean): number {
  return (pdf ? 100 : 24) * 1024 * 1024;
}

export function isPdf(file: File): boolean {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}

export function validateFile(file: File, imagesOnly: boolean): void {
  const pdf = isPdf(file);
  if ((pdf && imagesOnly) || (!pdf && !file.type.startsWith("image/") && !/\.(png|jpe?g|webp|bmp|gif|avif)$/i.test(file.name))) {
    throw new Error(t(imagesOnly ? "readerImageOnly" : "readerBadType"));
  }
  if (!file.size) throw new Error(t("readerEmptyFile"));
  if (file.size > byteLimit(pdf)) throw new Error(t("readerTooLarge"));
}

/** Fetch only a user-selected file and never send credentials with the request. */
export async function fetchFile(raw: string, pdf: boolean, signal: AbortSignal): Promise<Blob> {
  signal.throwIfAborted();
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error(t("readerUseFile")); }
  if ((!/^https?:$/.test(url.protocol) && !(!pdf && /^data:image\//i.test(raw))) || url.username || url.password) {
    throw new Error(t("readerUseFile"));
  }
  const response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", signal });
  const limit = byteLimit(pdf);
  if (!response.ok || !response.body) throw new Error(t("readerUseFile") + " (HTTP " + response.status + ")");
  const type = response.headers.get("content-type") ?? "";
  if (/text\/html/i.test(type) || Number(response.headers.get("content-length")) > limit) {
    await response.body.cancel();
    throw new Error(t(/text\/html/i.test(type) ? "readerUseFile" : "readerTooLarge"));
  }
  const reader = response.body.getReader();
  const chunks: ArrayBuffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error(t("readerTooLarge"));
      }
      chunks.push(new Uint8Array(value).buffer);
    }
  } finally { reader.releaseLock(); }
  if (!size) throw new Error(t("readerEmptyFile"));
  return new Blob(chunks, { type });
}
