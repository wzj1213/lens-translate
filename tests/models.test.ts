import { afterEach, expect, it, vi } from "vitest";
import { listModels, modelListUrl } from "../src/background/models";
import { PROVIDER_PRESETS } from "@shared/constants";
import { normalizeSettings } from "@shared/settings";

const base = { protocol: "openai" as const, endpoint: "http://localhost:11434/v1", apiKey: "" };
afterEach(() => vi.unstubAllGlobals());

it("resolves model paths from the configured service without changing the origin or query", () => {
  expect(modelListUrl(base)).toBe("http://localhost:11434/v1/models");
  expect(modelListUrl({ ...base, endpoint: "https://example.com/proxy/v3/chat/completions?team=abc" }))
    .toBe("https://example.com/proxy/v3/models?team=abc");
  expect(modelListUrl({ ...base, protocol: "anthropic", endpoint: "https://example.com" }))
    .toBe("https://example.com/v1/models");
  expect(() => modelListUrl({ ...base, endpoint: "https://user:pass@example.com" })).toThrow("invalidEndpoint");
});

it.each(["lmstudio", "ollama"] as const)("does not silently select a remote model ID for %s", provider => {
  const preset = PROVIDER_PRESETS[provider];
  const config = normalizeSettings({ provider, model: "", endpoint: preset.endpoint });
  expect(config.model).toBe("");
  expect(config.provider).toBe(provider);
});

it("lists installed models without credentials, request text, cookies or redirects", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ data: [{ id: "b" }, { id: "a" }, { id: "a" }, {}, 123, null] }));
  vi.stubGlobal("fetch", fetch);
  expect(await listModels(base)).toEqual(["a", "b"]);
  const [url, init] = fetch.mock.calls[0];
  expect(url).toBe("http://localhost:11434/v1/models");
  expect(init).toMatchObject({ method: "GET", credentials: "omit", redirect: "error", headers: {} });
  expect(init.body).toBeUndefined();
  expect(init.headers.Authorization).toBeUndefined();
});

it("preserves Anthropic authentication and redacts the secret on errors", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response("secret-fixture", { status: 401 }));
  vi.stubGlobal("fetch", fetch);
  await expect(listModels({ ...base, protocol: "anthropic", apiKey: "secret-fixture" })).rejects.toThrow("HTTP 401 — [redacted]");
  expect(fetch.mock.calls[0][1].headers["x-api-key"]).toBe("secret-fixture");
});

it("cancels an oversized catalog even without a length header", async () => {
  const cancel = vi.fn();
  vi.stubGlobal("fetch", async () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); }, cancel,
  })));
  await expect(listModels(base)).rejects.toThrow("modelsFailed");
  expect(cancel).toHaveBeenCalledOnce();
});

it("decodes model names across split UTF-8 code points", async () => {
  const data = new TextEncoder().encode(JSON.stringify({ models: [{ name: "本地模型" }] }));
  vi.stubGlobal("fetch", async () => new Response(new ReadableStream({
    start(controller) {
      for (let i = 0; i < data.length; i++) controller.enqueue(data.subarray(i, i + 1));
      controller.close();
    },
  })));
  await expect(listModels(base)).resolves.toEqual(["本地模型"]);
});
