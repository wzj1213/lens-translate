import { CACHE_PREFIX, CACHE_WRITE_CHUNK, MEMORY_CACHE_LIMIT } from "@shared/constants";
import { LRUCache } from "@shared/lruCache";
import type { CacheStats } from "@shared/types";

interface StoredEntry {
  t: string;
  c: number;
}

export interface PersistentCacheOptions {
  maxEntries: number;
  memoryLimit?: number;
}

const isCacheKey = (key: string) => key.startsWith(CACHE_PREFIX);
const READ_CHUNK = 512;

function fresh(entry: unknown, now: number, ttl: number): entry is StoredEntry {
  const value = entry as StoredEntry | undefined;
  return Boolean(value && typeof value.t === "string" && value.t.length > 0 &&
    Number.isFinite(value.c) && now - value.c >= 0 && now - value.c < ttl);
}

async function cacheKeys(): Promise<string[]> {
  const storage = chrome.storage.local;
  // Older Chrome versions don't support key enumeration without reading values.
  const keys = storage.getKeys ? await storage.getKeys() : Object.keys(await storage.get(null));
  return keys.filter(isCacheKey);
}

/** Mutations, expiry and clear run in submission order across all worker ports. */
export class PersistentCache {
  private readonly memory: LRUCache<StoredEntry>;
  private maxEntries: number;
  private sweepTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingSweepTtl = 0;
  private queue: Promise<void> = Promise.resolve();
  private epoch = 0;

  constructor(options: PersistentCacheOptions) {
    this.maxEntries = Math.max(1, options.maxEntries);
    this.memory = new LRUCache<StoredEntry>(options.memoryLimit ?? MEMORY_CACHE_LIMIT);
  }

  /** Capture before a request. Clearing also discards writes returning later. */
  get generation(): number {
    return this.epoch;
  }

  setMaxEntries(value: number): void {
    this.maxEntries = Math.max(1, value);
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.then(() => {}, () => {});
    return result;
  }

  private async remove(keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += READ_CHUNK) {
      const chunk = keys.slice(i, i + READ_CHUNK);
      await chrome.storage.local.remove(chunk);
      for (const key of chunk) this.memory.delete(key);
    }
  }

  getMany(keys: string[], ttlMs: number): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    return this.serial(async () => {
      const now = Date.now();
      const missing: string[] = [];
      for (const key of new Set(keys.filter(isCacheKey))) {
        const mem = this.memory.get(key);
        if (fresh(mem, now, ttlMs)) result.set(key, mem.t);
        else {
          this.memory.delete(key);
          missing.push(key);
        }
      }
      const expired: string[] = [];
      for (let i = 0; i < missing.length; i += READ_CHUNK) {
        const chunk = missing.slice(i, i + READ_CHUNK);
        const stored = await chrome.storage.local.get(chunk);
        for (const key of chunk) {
          const entry = stored[key];
          if (fresh(entry, now, ttlMs)) {
            result.set(key, entry.t);
            this.memory.set(key, entry);
          } else if (key in stored) expired.push(key);
        }
      }
      await this.remove(expired);
      return result;
    }).catch(() => result);
  }

  setMany(entries: Array<{ key: string; translated: string }>, ttlMs: number, epoch = this.epoch): Promise<void> {
    return this.serial(async () => {
      if (this.epoch !== epoch || !entries.length) return;
      const now = Date.now();
      for (let i = 0; i < entries.length; i += CACHE_WRITE_CHUNK) {
        if (this.epoch !== epoch) return;
        const chunk: Record<string, StoredEntry> = {};
        for (const { key, translated } of entries.slice(i, i + CACHE_WRITE_CHUNK)) {
          if (isCacheKey(key) && translated) chunk[key] = { t: translated, c: now };
        }
        if (!Object.keys(chunk).length) continue;
        await chrome.storage.local.set(chunk);
        for (const [key, value] of Object.entries(chunk)) this.memory.set(key, value);
      }
      if (this.epoch === epoch) this.scheduleSweep(ttlMs);
    }).catch(() => { /* Cache failure must not discard a successful translation. */ });
  }

  scheduleSweep(ttlMs: number): void {
    this.pendingSweepTtl = ttlMs;
    if (this.sweepTimer) return;
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = null;
      void this.sweep(this.pendingSweepTtl).catch(() => {});
    }, 5000);
  }

  sweep(ttlMs: number): Promise<void> {
    return this.serial(async () => {
      const keys = await cacheKeys();
      const now = Date.now();
      const live: Array<{ key: string; c: number }> = [];
      const expired: string[] = [];
      for (let i = 0; i < keys.length; i += READ_CHUNK) {
        const chunk = keys.slice(i, i + READ_CHUNK);
        const rows = await chrome.storage.local.get(chunk);
        for (const key of chunk) {
          const entry = rows[key];
          if (fresh(entry, now, ttlMs)) live.push({ key, c: entry.c });
          else expired.push(key);
        }
      }
      if (live.length > this.maxEntries) {
        live.sort((a, b) => a.c - b.c);
        for (let i = 0; i < live.length - this.maxEntries; i++) expired.push(live[i].key);
      }
      await this.remove(expired);
    });
  }

  stats(): Promise<CacheStats> {
    return this.serial(async () => {
      const keys = await cacheKeys();
      const bytes = keys.length ? await chrome.storage.local.getBytesInUse(keys) : 0;
      return { count: keys.length, bytes };
    });
  }

  /** Disabling the cache must also stop writes from requests already running. */
  invalidateWrites(): void {
    this.epoch++;
  }

  clear(): Promise<void> {
    this.invalidateWrites();
    if (this.sweepTimer) clearTimeout(this.sweepTimer);
    this.sweepTimer = null;
    return this.serial(async () => {
      this.memory.clear();
      await this.remove(await cacheKeys());
    });
  }
}
