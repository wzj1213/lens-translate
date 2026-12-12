import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { t } from "@shared/i18n";

export interface TextBox { text: string; x: number; y: number; w: number; h: number }
function joinText(left: string, right: string, nextLine: boolean, tight: boolean): string {
  const a = left.trimEnd(), b = right.trimStart();
  if (nextLine && /\p{L}-$/u.test(a) && /^\p{Ll}/u.test(b)) return a.slice(0, -1) + b;
  const compact = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(a) &&
    /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(b);
  return a + (compact || tight || /^[,.;?!。！？、，；：）】]/u.test(b) ? "" : " ") + b;
}

/** PDF.js may insert spaces between the glyphs of a tracked all-caps heading. */
export function headingText(value: string): string {
  const trimmed = value.trim();
  return /^(?:\p{Lu} ){2,}\p{Lu}$/u.test(trimmed) ? trimmed.replaceAll(" ", "") : value;
}

export function paragraphs(boxes: TextBox[]): TextBox[] {
  const groups: TextBox[] = [];
  let last: TextBox | undefined;
  for (const box of boxes) {
    const group = groups.at(-1);
    const sameLine = last && Math.abs(box.y - last.y) < Math.min(box.h, last.h) * 0.5 &&
      box.x >= last.x - box.h && box.x - (last.x + last.w) < 3 * box.h;
    const nextLine = group && last && box.y > last.y + last.h * 0.4 && box.y - last.y < last.h * 1.65 &&
      Math.abs(box.x - group.x) < 2 * box.h && Math.abs(box.h - last.h) < box.h * .25;
    if (group && (sameLine || nextLine) && group.text.length + box.text.length < 2200) {
      const right = Math.max(group.x + group.w, box.x + box.w);
      const bottom = Math.max(group.y + group.h, box.y + box.h);
      group.x = Math.min(group.x, box.x); group.y = Math.min(group.y, box.y);
      group.w = right - group.x; group.h = bottom - group.y;
      const tight = Boolean(sameLine && last && !/\s$/.test(last.text) && !/^\s/.test(box.text) &&
        last.text.length <= 2 && box.text.length <= 2 && box.x - last.x - last.w < box.h * .23);
      group.text = joinText(group.text, box.text, Boolean(nextLine), tight);
    } else groups.push({ ...box });
    last = box;
  }
  return groups;
}

export async function openPdf(data: Uint8Array, signal?: AbortSignal): Promise<PDFDocumentProxy> {
  signal?.throwIfAborted();
  const base = chrome.runtime.getURL("vendor/pdf/");
  const pdf = await import(base + "pdf.mjs") as typeof import("pdfjs-dist");
  pdf.GlobalWorkerOptions.workerSrc = base + "pdf.worker.mjs";
  signal?.throwIfAborted();
  const task = pdf.getDocument({ data, cMapUrl: base + "cmaps/", cMapPacked: true, standardFontDataUrl: base + "standard_fonts/",
    iccUrl: base + "iccs/", disableWorkerRendering: true, wasmUrl: base + "wasm/", useSystemFonts: true, enableXfa: false, stopAtErrors: false });
  const abort = () => { void task.destroy().catch(() => {}); };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const doc = await task.promise;
    signal?.throwIfAborted();
    return doc;
  } catch (error) {
    if (!signal?.aborted) abort();
    throw error;
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}

export async function renderPdf(page: PDFPageProxy, signal: AbortSignal, select: (text: string) => void) {
  signal.throwIfAborted();
  const viewport = page.getViewport({ scale: 1 });
  const scale = Math.min(3, 2600 / Math.max(viewport.width, viewport.height));
  const canvas = document.createElement("canvas");
  const pixels = page.getViewport({ scale });
  canvas.width = Math.ceil(pixels.width); canvas.height = Math.ceil(pixels.height);
  const task = page.render({ canvas, viewport: pixels });
  const cancel = () => task.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const [, content] = await Promise.all([task.promise, page.getTextContent().catch(() => ({ items: [] }))]);
    signal.throwIfAborted();
    const boxes: TextBox[] = [];
    for (const item of content.items) {
      if (!("str" in item) || !item.str.trim()) continue;
      const [a, b, , , x, y] = item.transform;
      const angle = Math.atan2(b, a);
      const dx = Math.cos(angle), dy = Math.sin(angle);
      const h = item.height || Math.hypot(a, b);
      const points = [0, item.width].flatMap(w => [-.2, .85].map(offset =>
        viewport.convertToViewportPoint(x + dx * w - dy * h * offset, y + dy * w + dx * h * offset)));
      const xs = points.map(point => point[0]), ys = points.map(point => point[1]);
      const left = Math.max(0, Math.min(...xs)), top = Math.max(0, Math.min(...ys));
      const right = Math.min(viewport.width, Math.max(...xs)), bottom = Math.min(viewport.height, Math.max(...ys));
      if (right > left && bottom > top) {
        boxes.push({ text: headingText(item.str), x: left, y: top, w: right - left, h: bottom - top });
      }
    }
    const regions = document.createDocumentFragment();
    const groups = paragraphs(boxes);
    for (const block of groups) {
      const button = document.createElement("button");
      button.className = "region";
      button.type = "button";
      button.setAttribute("aria-pressed", "false");
      button.setAttribute("aria-label", t("readerTranslate") + " · " + block.text.slice(0, 100));
      button.style.left = 100 * block.x / viewport.width + "%";
      button.style.top = 100 * block.y / viewport.height + "%";
      button.style.width = 100 * block.w / viewport.width + "%";
      button.style.height = 100 * block.h / viewport.height + "%";
      button.addEventListener("click", () => {
        button.parentElement?.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
        button.setAttribute("aria-pressed", "true"); select(block.text);
      });
      regions.append(button);
    }
    return { canvas, regions, hasText: groups.length > 0, text: groups.map(row => row.text.trim()).join("\n\n") };
  } finally { signal.removeEventListener("abort", cancel); }
}
