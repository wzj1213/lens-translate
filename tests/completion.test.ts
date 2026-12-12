import { describe, it, expect, vi } from "vitest";
import { readCompletion } from "@features/translate/background/completion";

function stream(text: string): Response {
  const bytes = new TextEncoder().encode(text);
  return new Response(new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i++) controller.enqueue(bytes.subarray(i, i + 1));
      controller.close();
    },
  }), { headers: { "Content-Type": "text/plain" } });
}

const frame = (word: string) => "data: " + JSON.stringify({ choices: [{ delta: { content: word } }] });

describe("Provider responses", () => {
  it.each(["\n", "\r\n", "\r"])("reads a final line without a newline with %j split across chunks", async newline => {
    const delta = vi.fn();
    const text = ["\ufeff: keep alive", "", frame("你"), "", frame("好 😊")].join(newline);
    expect(await readCompletion(stream(text), "", delta)).toBe("你好 😊");
    expect(delta.mock.calls).toEqual([["你"], ["好 😊"]]);
  });

  it("supports multiline SSE payloads and adjacent single-line frames", async () => {
    const multi = 'data: {"choices":\ndata: [{"delta":{"content":"Hello"}}]}\n\n';
    expect(await readCompletion(stream(multi + frame(" reader") + "\n" + frame("!") + "\ndata: [DONE]"), "")).toBe("Hello reader!");
  });

  it("handles buffered JSON with a misleading header", async () => {
    const data = { choices: [{ message: { content: [{ type: "text", text: "Buffered reply" }] } }] };
    expect(await readCompletion(stream("\n " + JSON.stringify(data, null, 2)), "")).toBe("Buffered reply");
  });

  it("does not return a partial translation when an SSE error follows a delta", async () => {
    const text = frame("Incomplete") + '\n\nevent: error\ndata: {"error":{"message":"Bad secret-123","type":"overloaded_error"}}\n\n';
    await expect(readCompletion(stream(text), "secret-123")).rejects.toMatchObject({
      message: "Bad [redacted]", retryable: true,
    });
  });

  it("handles an Anthropic delta, including a trailing stop event", async () => {
    const text = 'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"文字"}}\n\ndata: {"type":"message_stop"}';
    expect(await readCompletion(stream(text), "")).toBe("文字");
  });

  it.each([
    { choices: [{ message: { content: "Partial" }, finish_reason: "length" }] },
    { type: "message_delta", delta: { stop_reason: "max_tokens" } },
    { content: [{ text: "Partial" }], stop_reason: "max_tokens" },
  ])("rejects output limits for both response formats", async payload => {
    await expect(readCompletion(Response.json(payload), "")).rejects.toThrow("errTruncated");
    await expect(readCompletion(stream(frame("a") + "\n\ndata: " + JSON.stringify(payload)), "")).rejects.toThrow("errTruncated");
  });

  it("rejects malformed data after an apparently usable prefix", async () => {
    await expect(readCompletion(stream(frame("a") + "\n\ndata: {"), "")).rejects.toThrow("errStream");
  });
});

it.each([
  ["invalid_api_key", 401], ["insufficient_quota", 402], ["rate_limit_exceeded", 429],
  ["permission_error", 403], ["model_not_found", 404],
])("recognizes provider error %s independently of the HTTP status", async (code, status) => {
  const error = { message: "Denied test-secret", type: "generic_error", code };
  await expect(readCompletion(Response.json({ error }), "test-secret")).rejects.toMatchObject({
    message: "Denied [redacted]", status,
  });
});

it("interrupts oversized streams and rejects HTML gateway pages", async () => {
  const cancel = vi.fn();
  const body = new ReadableStream({ start(controller) {
    controller.enqueue(new Uint8Array(4 * 1024 * 1024 + 1));
  }, cancel });
  await expect(readCompletion(new Response(body), "")).rejects.toThrow("errStream");
  expect(cancel).toHaveBeenCalledOnce();
  await expect(readCompletion(stream(" <html><title>Sign in</title>"), "")).rejects.toThrow("errStream");
});
