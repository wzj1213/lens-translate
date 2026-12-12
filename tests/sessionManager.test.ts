import { afterEach, expect, it, vi } from "vitest";
import { TranslationSession } from "@features/translate/background/sessionManager";
import { PersistentCache } from "@features/translate/background/persistentCache";
import type { PortOutbound, Segment } from "@shared/types";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const items = [
  { id: "a", text: "First example." }, { id: "b", text: "Second example." },
  { id: "c", text: "Third example." }, { id: "d", text: "Second example." },
];

function setup(answer: (rows: Segment[], index: number) => Response) {
  const calls: Segment[][] = [];
  const messages: PortOutbound[] = [];
  const settings = { endpoint: "https://model.test", cacheEnabled: false, maxConcurrency: 1, batchMaxChars: 1000 };
  vi.stubGlobal("chrome", { storage: { local: { get: async () => ({ lensSettings: settings }) } } });
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { items } = JSON.parse(JSON.parse(String(init.body)).messages.at(-1).content);
    calls.push(items);
    return answer(items, calls.length);
  });
  const port = { sender: { tab: { title: "Private reading", url: "https://private.test/reading" } }, postMessage(m: PortOutbound) { messages.push(m); } } as chrome.runtime.Port;
  const session = new TranslationSession(port, new PersistentCache({ maxEntries: 100 }));
  return { calls, messages, session, settings };
}

function reply(rows: Segment[]) {
  const content = JSON.stringify({ items: rows.map(r => ({ id: r.id, translated: "OK " + r.text })) });
  return Response.json({ choices: [{ message: { content } }] });
}

it("repairs just the omitted items and fans out duplicates exactly once", async () => {
  const { calls, messages, session } = setup((rows, i) => reply(i === 1 ? rows.slice(0, 1) : rows));
  await session.start(items);
  await vi.waitFor(() => expect(messages.at(-1)).toEqual({ type: "SESSION_COMPLETE", total: 4, completed: 4, failed: 0 }));
  const requests = calls.map(rows => rows.map(r => r.text));
  expect(requests).toEqual([["First example.", "Second example.", "Third example."], ["Second example."], ["Third example."]]);
  const results = messages.flatMap(m => m.type === "TRANSLATION_RESULT" ? m.items.map(r => r.id) : []);
  expect(results.sort()).toEqual(["a", "b", "c", "d"]);
  session.append(items);
  expect(calls.length).toBe(3);
});

it("does not loop on missing rows or count errors twice", async () => {
  const { calls, messages, session } = setup((rows, i) => reply(i === 1 ? rows.slice(0, 1) : []));
  await session.start(items);
  await vi.waitFor(() => expect(messages.at(-1)).toEqual({ type: "SESSION_COMPLETE", total: 4, completed: 1, failed: 3 }));
  expect(calls).toHaveLength(3);
  const ids = messages.flatMap(m => m.type === "TRANSLATION_ERROR" ? m.ids : []);
  expect(ids.sort()).toEqual(["b", "c", "d"]);
});

it("cancels a backoff without leaving a timer or restarting a request", async () => {
  vi.useFakeTimers();
  const { session, messages, calls } = setup(() => new Response("throttled", { status: 429 }));
  await session.start(items);
  await vi.advanceTimersByTimeAsync(20);
  expect(messages.some(m => m.type === "RETRYING")).toBe(true);
  session.cancel("stop");
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(5000);
  expect(calls).toHaveLength(1);
  expect(messages.at(-1)?.type).toBe("SESSION_CANCELLED");
});

it("fails explicitly when preparing a job throws", async () => {
  const { session, messages, calls, settings } = setup(reply);
  settings.cacheEnabled = true;
  vi.spyOn(PersistentCache.prototype, "getMany").mockRejectedValueOnce(new Error("storage unavailable"));
  try {
    await session.start(items);
    expect(calls).toHaveLength(0);
    expect(messages.at(-1)?.type).toBe("FATAL_ERROR");
  } finally { vi.restoreAllMocks(); }
});

it("assembles repeated chunks into a single result in source order", async () => {
  const { calls, messages, session } = setup(reply);
  const a = "A".repeat(870) + ".";
  const b = "B".repeat(810) + "!";
  await session.start([{ id: "article", text: a + " " + b + " " + a }]);
  await vi.waitFor(() => expect(messages.at(-1)).toEqual({ type: "SESSION_COMPLETE", total: 1, completed: 1, failed: 0 }));
  expect(calls.map(rows => rows.map(r => r.text))).toEqual([[a], [b]]);
  const results = messages.flatMap(m => m.type === "TRANSLATION_RESULT" ? m.items : []);
  expect(results).toEqual([{ id: "article", translated: "OK " + a + " OK " + b + " OK " + a }]);
});

it("does not paint a partial paragraph or leak chunk IDs on a failing request", async () => {
  const { messages, session } = setup((rows, index) => index === 1 ? reply(rows) : new Response("Oops", { status: 403 }));
  await session.start([{ id: "article", text: "A".repeat(850) + ". " + "B".repeat(850) }]);
  await vi.waitFor(() => expect(messages.at(-1)).toMatchObject({ type: "FATAL_ERROR", retryPending: true, message: expect.stringContaining("403") }));
  expect(messages.filter(m => m.type === "TRANSLATION_RESULT")).toEqual([]);
  expect(messages.flatMap(m => m.type === "TRANSLATION_ERROR" ? m.ids : [])).toEqual([]);
});

it("keeps restored contact details out of persistent cache when masking is on", async () => {
  const { session, messages, settings } = setup(reply);
  settings.cacheEnabled = true;
  const write = vi.spyOn(PersistentCache.prototype, "setMany").mockResolvedValue(undefined);
  try {
    await session.start([{ id: "contact", text: "Reach me at jane@example.com" }, items[0]]);
    await vi.waitFor(() => expect(messages.at(-1)).toEqual({ type: "SESSION_COMPLETE", total: 2, completed: 2, failed: 0 }));
    const results = messages.flatMap(m => m.type === "TRANSLATION_RESULT" ? m.items : []);
    expect(results.find(r => r.id === "contact")?.translated).toContain("jane@example.com");
    expect(write.mock.calls.flatMap(([rows]) => rows.map(r => r.translated))).toEqual(["OK First example."]);
  } finally { vi.restoreAllMocks(); }
});

const longPage = Array.from({ length: 150 }, (_, id) => ({ id: String(id), text: "News item " + id }));

it("waits before admitting queued or newly appended jobs after a 429", async () => {
  vi.useFakeTimers();
  const { session, calls, messages } = setup((rows, i) => i === 1
    ? new Response("busy", { status: 429, headers: { "Retry-After": "3" } }) : reply(rows));
  await session.start(longPage);
  await vi.advanceTimersByTimeAsync(1);
  session.append(items);
  await vi.advanceTimersByTimeAsync(2998);
  expect(calls).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(calls[1]).toEqual(calls[0]);
  expect(messages.at(-1)).toEqual({ type: "SESSION_COMPLETE", total: 154, completed: 154, failed: 0 });
  expect(vi.getTimerCount()).toBe(0);
});

it("stops the full run on invalid credentials and leaves no other outstanding work", async () => {
  const { session, calls, messages } = setup(() => new Response("not authorized", { status: 401 }));
  await session.start(longPage);
  await vi.waitFor(() => expect(messages.at(-1)).toMatchObject({ type: "FATAL_ERROR", retryPending: true }));
  session.append(items);
  expect(calls).toHaveLength(1);
  expect(messages.filter(message => message.type === "SESSION_CANCELLED")).toHaveLength(0);
});

it("stops after repeated rate limits instead of cycling through the rest of the page", async () => {
  vi.useFakeTimers();
  const { session, calls, messages } = setup(() => new Response("busy", { status: 429, headers: { "Retry-After": "1" } }));
  await session.start(longPage);
  await vi.advanceTimersByTimeAsync(5000);
  expect(messages.at(-1)).toMatchObject({ type: "FATAL_ERROR", retryPending: true });
  expect(calls).toHaveLength(3);
  expect(vi.getTimerCount()).toBe(0);
});

it("omits site and title when contextual requests are disabled", async () => {
  const { settings, session, messages } = setup(reply);
  Object.assign(settings, { includeContext: false });
  const bodies: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    bodies.push(String(init.body));
    return reply(JSON.parse(JSON.parse(String(init.body)).messages.at(-1).content).items);
  });
  await session.start(items);
  await vi.waitFor(() => expect(messages.at(-1)?.type).toBe("SESSION_COMPLETE"));
  expect(bodies.length).toBe(1);
  expect(bodies[0]).not.toMatch(/private\.test|Private reading/);
});

it.each([
  { choices: [{ finish_reason: "length" }] },
  { choices: [{ message: { content: "{broken" } }] },
  { content: [{ text: "Partial" }], stop_reason: "max_tokens" },
])("repairs unusable multi-row responses once in smaller requests", async payload => {
  const { session, calls, messages } = setup((rows, index) => index === 1 ? Response.json(payload) : reply(rows));
  await session.start(items);
  await vi.waitFor(() => expect(messages.at(-1)).toMatchObject({ type: "SESSION_COMPLETE", completed: 4, failed: 0 }));
  expect(calls.map(rows => rows.length)).toEqual([3, 2, 1]);
});

it("never re-requests a completed row after a streamed token limit", async () => {
  const frame = (choice: unknown) => "data: " + JSON.stringify({ choices: [choice] }) + "\n\n";
  const { session, calls, messages } = setup((rows, index) => index === 1
    ? new Response(frame({ delta: { content: '{"items":[{"id":"1","translated":"First."},' } }) +
      frame({ finish_reason: "length" })) : reply(rows));
  await session.start(items);
  await vi.waitFor(() => expect(messages.at(-1)).toMatchObject({ type: "SESSION_COMPLETE", completed: 4, failed: 0 }));
  expect(calls.slice(1).flatMap(rows => rows.map(r => r.text))).toEqual(["Second example.", "Third example."]);
});

it("limits repair of repeated format errors and does not split explicit refusals", async () => {
  for (const refused of [false, true]) {
    const { session, calls, messages } = setup(() => Response.json({
      choices: [refused ? { finish_reason: "content_filter" } : { message: { content: "bad json" } }],
    }));
    await session.start(items);
    await vi.waitFor(() => expect(messages.at(-1)).toMatchObject({ type: "SESSION_COMPLETE", completed: 0, failed: 4 }));
    expect(calls.length).toEqual(refused ? 1 : 3);
  }
});

it("treats error frames with exhausted quota as a service-wide failure", async () => {
  const { session, calls, messages } = setup(() => Response.json({ error: { code: "insufficient_quota" } }));
  await session.start(longPage);
  await vi.waitFor(() => expect(messages.at(-1)).toMatchObject({ type: "FATAL_ERROR", retryPending: true }));
  expect(calls).toHaveLength(1);
});
