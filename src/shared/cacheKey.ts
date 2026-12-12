import type { ApiProtocol } from "./types";
import { CACHE_PREFIX } from "./constants";
import { normalizeEndpoint } from "./endpoint";
import { parseGlossary } from "./prompt";
import { normalizeText } from "./util";

export interface CacheKeyInput {
  endpoint: string;
  protocol?: ApiProtocol;
  model: string;
  targetLang: string;
  glossary?: string;
  context?: string;
  multiline?: boolean;
  maskSensitive?: boolean;
}

/** Hash the actual fields, with unambiguous boundaries even in multiline drafts. */
export async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return toHex(new Uint8Array(digest));
}

export function cacheKeyFor(input: CacheKeyInput): (text: string) => Promise<string> {
  // Parse the glossary and encode the shared prefix just once per wave.
  // Comments and whitespace have no effect on the model prompt.
  const prefix = JSON.stringify([
    normalizeEndpoint(input.endpoint, input.protocol),
    String(input.model || "").trim(), String(input.targetLang || "").trim(),
    parseGlossary(input.glossary), input.context || "",
    Boolean(input.multiline), input.maskSensitive !== false,
  ]);
  return async text => {
    const source = input.multiline ? text.trim() : normalizeText(text);
    return CACHE_PREFIX + await sha256(prefix + "\n" + source);
  };
}

export async function createCacheKey(input: CacheKeyInput, text: string): Promise<string> {
  return cacheKeyFor(input)(text);
}

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}
