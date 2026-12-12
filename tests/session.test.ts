import { afterEach, describe, expect, it, vi } from "vitest";
import type { PortOutbound } from "@shared/types";
import { PageSession } from "@features/translate/content/session";
import { Renderer } from "@features/translate/content/render";

afterEach(() => { vi.unstubAllGlobals(); });

function setup() {
  let send!: (msg: PortOutbound) => void;
  let disconnect!: () => void;
  let frame!: () => void;
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => { frame = cb; });
  const port = {
    onMessage: { addListener(fn: typeof send) { send = fn; } },
    onDisconnect: { addListener(fn: typeof disconnect) { disconnect = fn; } },
    disconnect: vi.fn(), postMessage: vi.fn(),
  };
  vi.stubGlobal("chrome", { runtime: { id: "test", connect: () => port } });
  const renderer = new Renderer();
  const paint = vi.spyOn(renderer, "applyTranslation");
  const fail = vi.spyOn(renderer, "markError");
  const handlers = {
    onComplete: vi.fn(), onDropped: vi.fn(), onBusy: vi.fn(), onProgress: vi.fn(),
    onCancelled: vi.fn(), onFatal: vi.fn(), onRetry: vi.fn(),
  };
  const session = new PageSession(renderer, [{ id: "a", text: "Test" }], handlers, { targetLang: "zh", sample: "" });
  session.start();
  const result = () => send({ type: "TRANSLATION_RESULT", items: [{ id: "a", translated: "测试" }], fromCache: false });
  const complete = () => send({ type: "SESSION_COMPLETE", total: 1, completed: 1, failed: 0 });
  return { session, handlers, result, complete, send, paint, fail, disconnect, flush: () => frame() };
}

describe("Page session lifecycle", () => {
  it("discards pending writes and late callbacks when cancelled", () => {
    const s = setup();
    s.result();
    s.session.cancel();
    s.result();
    s.complete();
    s.disconnect();
    s.flush();
    expect(s.paint).not.toHaveBeenCalled();
    expect(s.handlers.onComplete).not.toHaveBeenCalled();
    expect(s.handlers.onDropped).not.toHaveBeenCalled();
    expect(s.handlers.onBusy.mock.calls).toEqual([[true], [false]]);
  });

  it("retains finished translations after a port disconnect but drops the session only once", () => {
    const s = setup();
    s.result();
    s.disconnect();
    s.disconnect();
    s.complete();
    s.flush();
    expect(s.paint).toHaveBeenCalledExactlyOnceWith("a", "测试");
    expect(s.handlers.onDropped).toHaveBeenCalledTimes(1);
    expect(s.handlers.onComplete).not.toHaveBeenCalled();
  });

  it("prioritizes valid translations over batch errors in either order", () => {
    const s = setup();
    const error = () => s.send({ type: "TRANSLATION_ERROR", ids: ["a"], message: "partial" });
    error(); s.result(); error(); s.complete(); s.flush();
    expect(s.paint).toHaveBeenCalledExactlyOnceWith("a", "测试");
    expect(s.fail).not.toHaveBeenCalled();
    expect(s.handlers.onComplete).toHaveBeenCalledTimes(1);
  });
});
