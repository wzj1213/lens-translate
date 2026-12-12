import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PersistentCache } from "@features/translate/background/persistentCache";
import { CACHE_PREFIX } from "@shared/constants";

const key = (id: string) => CACHE_PREFIX + id;
const row = (id: string) => ({ key: key(id), translated: "译文 " + id });
let values: Record<string, unknown>;
const storage = {
  get: vi.fn(async (keys: string[] | null) => {
    if (keys == null) return { ...values };
    return Object.fromEntries(keys.filter(k => k in values).map(k => [k, values[k]]));
  }),
  set: vi.fn(async (items: Record<string, unknown>) => { Object.assign(values, items); }),
  remove: vi.fn(async (keys: string[]) => { for (const k of keys) delete values[k]; }),
  getKeys: vi.fn(async () => Object.keys(values)),
  getBytesInUse: vi.fn(async (keys: string[]) => keys.reduce((n, k) =>
    n + new TextEncoder().encode(k + JSON.stringify(values[k])).length, 0)),
};
let cache: PersistentCache;
beforeEach(() => {
  vi.useFakeTimers();
  values = { lensSettings: { apiKey: "never read" }, unrelated: "test" };
  vi.stubGlobal("chrome", { storage: { local: storage } });
  cache = new PersistentCache({ maxEntries: 2 });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("counts bytes from storage and does not read unrelated keys during maintenance", async () => {
  await cache.setMany([row("a"), { key: "lensSettings", translated: "wrong" }], 1000);
  const stats = await cache.stats();
  expect(stats.count).toBe(1);
  expect(stats.bytes).toBeGreaterThan(key("a").length + JSON.stringify(values[key("a")]).length);
  await cache.sweep(1000);
  await cache.clear();
  expect(values).toEqual({ lensSettings: { apiKey: "never read" }, unrelated: "test" });
  expect(storage.get).toHaveBeenCalledExactlyOnceWith([key("a")]);
  expect(storage.getBytesInUse).toHaveBeenCalledExactlyOnceWith([key("a")]);
  expect(await cache.getMany([key("a")], 1000)).toEqual(new Map());
});

it("evicts the same entries from memory and disk, including expired or malformed entries", async () => {
  for (const id of ["a", "b", "c"]) {
    await cache.setMany([row(id)], 1000);
    vi.advanceTimersByTime(50);
  }
  values[key("x")] = { c: Date.now() + 200, t: "future" };
  values[key("y")] = { t: "bad" };
  await cache.sweep(1000);
  const ids = ["a", "b", "c", "x", "y"].map(key);
  expect([...await cache.getMany(ids, 1000)]).toEqual([[key("b"), "译文 b"], [key("c"), "译文 c"]]);
  vi.advanceTimersByTime(1050);
  expect(await cache.getMany(ids, 1000)).toEqual(new Map());
  expect((await cache.stats()).count).toBe(0);
});

it("prevents late network writes and queued writes from repopulating a cleared cache", async () => {
  const epoch = cache.generation;
  await Promise.all([cache.setMany([row("a")], 1000), cache.clear(), cache.setMany([row("b")], 1000, epoch)]);
  expect((await cache.stats()).count).toBe(0);
  await cache.setMany([row("c")], 1000);
  expect((await cache.stats()).count).toBe(1);
});

it("cannot let an old expiry check delete a concurrent refresh", async () => {
  values[key("a")] = { t: "old", c: Date.now() - 2000 };
  await Promise.all([cache.getMany([key("a")], 1000), cache.setMany([row("a")], 1000)]);
  expect(values[key("a")]).toMatchObject({ t: "译文 a" });
});

it("reports failed clears, recovers the queue and still works without getKeys", async () => {
  vi.stubGlobal("chrome", { storage: { local: { ...storage, getKeys: undefined } } });
  await cache.setMany([row("a")], 1000);
  storage.remove.mockRejectedValueOnce(new Error("not available"));
  await expect(cache.clear()).rejects.toThrow("not available");
  expect((await cache.stats()).count).toBe(1);
  await cache.clear();
  expect(await cache.stats()).toEqual({ count: 0, bytes: 0 });
});

it("stops stale in-flight writes when disabled without deleting old translations", async () => {
  const epoch = cache.generation;
  await cache.setMany([row("a")], 1000);
  cache.invalidateWrites();
  await cache.setMany([row("b")], 1000, epoch);
  await cache.setMany([row("c")], 1000, cache.generation);
  expect([...(await cache.getMany(["a", "b", "c"].map(key), 1000)).keys()]).toEqual([key("a"), key("c")]);
});
