export interface ApiErrorLike {
  name?: string;
  status?: number;
  retryAfter?: string | null;
  retryable?: boolean;
}

export function isRetryable(error: ApiErrorLike | null | undefined): boolean {
  if (!error) return false;
  if (error.retryable) return true;
  if (error.name === "AbortError") return true;
  if (typeof error.status === "number") {
    return error.status === 408 || error.status === 425 || error.status === 429 || error.status >= 500;
  }
  return false;
}

/**
 * Backoff with jitter. Accept seconds or HTTP dates. Avoid a timer overflow for outlandish values.
 * `rand` is injectable for deterministic tests.
 */
export function getRetryDelayMs(
  error: ApiErrorLike | null | undefined,
  attempt: number,
  rand: () => number = Math.random,
): number {
  const retryAfter = error?.retryAfter?.trim();
  if (retryAfter) {
    const delay = /^\d+(?:\.\d+)?$/.test(retryAfter)
      ? Number(retryAfter) * 1000
      : /[a-z]/i.test(retryAfter) ? Date.parse(retryAfter) - Date.now() : NaN;
    if (Number.isFinite(delay) && delay >= 0) return Math.min(120_000, Math.max(500, delay));
  }
  const base = 800 * 2 ** attempt;
  return base + Math.floor(rand() * 300);
}
