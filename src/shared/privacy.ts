import type { ChatMessage } from "./prompt";

// Restrict a match to a single address so long runs of text stay cheap to scan.
const EMAIL = /[\w.!#$%&'*+/=?^{}|~-]{1,64}@[\w.-]{1,253}\.[A-Za-z]{2,63}/g;
const PHONE = /(?<![\w])(?:\+?\d{1,3}[-. ]?)?(?:\(\d{2,4}\)|\d{2,4})[-. ]?\d{3,4}[-. ]?\d{4}(?![\w])/g;
const PLACEHOLDER = /__LENS_[a-f0-9]{32}_\d+__/g;

export function containsContact(text: string): boolean {
  return !text.matchAll(EMAIL).next().done || !text.matchAll(PHONE).next().done;
}

export function contactRanges(text: string): { start: number; end: number }[] {
  return [...text.matchAll(EMAIL), ...text.matchAll(PHONE)]
    .map(match => ({ start: match.index!, end: match.index! + match[0].length }))
    .sort((a, b) => a.start - b.start);
}

/** Cut optional context before a contact instead of leaking a partial address. */
export function contextPrefix(text: string, limit: number): string {
  if (text.length <= limit) return text;
  // The longest supported email is < 400 chars. Inspect only the boundary.
  const start = Math.max(0, limit - 400);
  const span = contactRanges(text.slice(start, limit + 400)).find(range =>
    start + range.start < limit && start + range.end > limit);
  const end = span ? start + span.start : limit;
  return text.slice(0, end).replace(/[\ud800-\udbff]$/, "");
}

export function protectMessages(messages: ChatMessage[], enabled: boolean) {
  const tokens = new Map<string, string>();
  const originals = new Map<string, string>();
  let prefix = "";

  const tokenFor = (value: string) => {
    let token = tokens.get(value);
    if (!token) {
      prefix ||= "__LENS_" + crypto.randomUUID().replace(/-/g, "") + "_";
      token = prefix + tokens.size + "__";
      tokens.set(value, token);
      originals.set(token, value);
    }
    return token;
  };

  const protectedMessages = enabled ? messages.map(message => ({
    ...message, content: message.content.replace(EMAIL, tokenFor).replace(PHONE, tokenFor),
  })) : messages;
  if (tokens.size && protectedMessages[0]?.role === "system") {
    protectedMessages[0].content += "\nCopy all __LENS_…__ placeholders exactly and keep each one in its original item.";
  }

  return {
    messages: protectedMessages,
    masked: tokens.size > 0,
    restore(text: string, source?: string): string {
      if (!tokens.size) return text;
      return text.replace(PLACEHOLDER, token => {
        const value = originals.get(token);
        if (value === undefined) return token;
        // Never reinsert an address from a different row, page title or glossary.
        return source === undefined || source.includes(value) ? value : "[redacted]";
      });
    },
  };
}
