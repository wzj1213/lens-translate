import { contactRanges } from "./privacy";

export interface Passage {
  text: string;
  /** Whitespace after this part, reinserted only after translation. */
  separator: string;
}

/** Prefer paragraphs, then sentences, then words. Never bisect a contact or surrogate pair. */
export function splitPassage(input: string, limit: number): Passage[] {
  const text = input.trim();
  if (!text) return [];
  const size = Math.max(2, Math.floor(limit));
  if (text.length <= size) return [{ text, separator: "" }];
  const protectedSpans = contactRanges(text);
  let span = 0;
  const parts: Passage[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + size, text.length);
    if (end < text.length) {
      const window = text.slice(start, end);
      const lower = Math.floor(size * 0.45);
      const lastBreak = window.lastIndexOf("\n");
      let cut = lastBreak >= lower ? lastBreak : -1;
      if (cut < 0) {
        for (const match of window.matchAll(/[。！？]|[.!?](?=\s)/gu)) {
          if (match.index! >= lower) cut = match.index! + 1;
        }
      }
      if (cut < 0 && !/\s/.test(text[end])) {
        for (let i = window.length - 1; i >= lower; i--) {
          if (/\s/.test(window[i])) { cut = i; break; }
        }
      }
      if (cut > 0) end = start + cut;
      if (/[\ud800-\udbff]/.test(text[end - 1])) end--;
      while (span < protectedSpans.length && protectedSpans[span].end <= end) span++;
      const contact = protectedSpans[span];
      if (contact && contact.start < end) end = contact.start > start ? contact.start : contact.end;
    }
    let next = end;
    while (next < text.length && /\s/.test(text[next])) next++;
    const content = text.slice(start, end).trimEnd();
    parts.push({ text: content, separator: text.slice(start + content.length, next) });
    start = next;
  }
  return parts;
}

/** Translate long drafts sequentially. Abort stops before sending the next part. */
export async function translatePassage(
  text: string,
  limit: number,
  translate: (text: string) => Promise<string>,
  signal?: AbortSignal,
  onSeparator?: (separator: string) => void,
): Promise<string> {
  const translated: string[] = [];
  for (const part of splitPassage(text, limit)) {
    signal?.throwIfAborted();
    const result = await translate(part.text);
    signal?.throwIfAborted();
    if (!result.trim()) throw new Error("Empty translation.");
    translated.push(result.trim(), part.separator);
    if (part.separator) onSeparator?.(part.separator);
  }
  return translated.join("");
}
