import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { recognize, releaseOcr } from "../src/reader/ocr";

const start = vi.hoisted(() => vi.fn());
vi.mock("tesseract.js", () => ({ createWorker: start, OEM: { LSTM_ONLY: 1 } }));

const scan = (lang = "eng", signal = new AbortController().signal, progress = vi.fn()) =>
  recognize(document.createElement("canvas"), lang, signal, progress);

function build() {
  return {
    recognize: vi.fn().mockResolvedValue({ data: { text: "  Hello  " } }),
    terminate: vi.fn().mockResolvedValue(undefined),
  };
}

beforeEach(() => {
  vi.stubGlobal("chrome", { runtime: { getURL: (path: string) => path } });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    fillRect: vi.fn(), drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
});

afterEach(() => {
  releaseOcr();
  start.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("shares an engine across nearby scans but releases idle memory after 45 seconds", async () => {
  vi.useFakeTimers();
  const worker = build();
  start.mockResolvedValue(worker);
  await expect(scan()).resolves.toBe("Hello");
  await vi.advanceTimersByTimeAsync(40_000);
  const progress = vi.fn();
  worker.recognize.mockImplementationOnce(async () => {
    start.mock.calls[0][2].logger({ status: "recognizing text", progress: 0.25 });
    return { data: { text: "Next page" } };
  });
  await expect(scan("eng", undefined, progress)).resolves.toBe("Next page");
  expect(progress).toHaveBeenCalledOnce();
  expect(start).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(44_999);
  expect(worker.terminate).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it("releases the warm worker on document or language changes", async () => {
  const first = build(), second = build();
  start.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  await scan();
  await scan("jpn");
  expect(start.mock.calls[1][0]).toEqual(["jpn", "eng"]);
  expect(first.terminate).toHaveBeenCalledOnce();
  releaseOcr();
  releaseOcr();
  await Promise.resolve();
  expect(second.terminate).toHaveBeenCalledOnce();
});

it("disposes of late initialization without affecting a new scan", async () => {
  const first = build(), second = build(), controller = new AbortController();
  let ready!: (worker: typeof first) => void;
  start.mockReturnValueOnce(new Promise(resolve => { ready = resolve; })).mockResolvedValueOnce(second);
  const stale = scan("eng", controller.signal);
  controller.abort();
  await expect(stale).rejects.toMatchObject({ name: "AbortError" });
  await scan();
  ready(first);
  await scan();
  expect(first.recognize).not.toHaveBeenCalled();
  expect(first.terminate).toHaveBeenCalledOnce();
  expect(second.recognize).toHaveBeenCalledTimes(2);
  expect(second.terminate).not.toHaveBeenCalled();
});

it("discards failed and interrupted engines, including reused ones", async () => {
  const first = build(), second = build(), third = build();
  start.mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockResolvedValueOnce(third);
  await scan();
  first.recognize.mockImplementationOnce(() => {
    start.mock.calls[0][2].errorHandler(new Error("OCR error"));
    return new Promise(() => {});
  });
  await expect(scan()).rejects.toThrow("OCR error");
  const controller = new AbortController();
  second.recognize.mockImplementationOnce(() => {
    controller.abort();
    return new Promise(() => {});
  });
  await expect(scan("eng", controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  await expect(scan()).resolves.toBe("Hello");
  expect(first.terminate).toHaveBeenCalledOnce();
  expect(second.terminate).toHaveBeenCalledOnce();
  expect(third.terminate).not.toHaveBeenCalled();
});
