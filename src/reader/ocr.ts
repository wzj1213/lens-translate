import { createWorker, OEM } from "tesseract.js";
import { t } from "@shared/i18n";

const betweenCjkCharacters = /(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[ \t]+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])/gu;

export function recognizedText(text: string, language: string): string {
  return (language === "eng" ? text : text.replace(betweenCjkCharacters, "")).trim();
}

type Progress = (message: string) => void;
interface Engine {
  language: string;
  worker: ReturnType<typeof createWorker>;
  progress?: Progress;
  fail?: (reason: unknown) => void;
}

// One warm engine per open document, never shared across active jobs.
const IDLE_MS = 45_000;
let idle: Engine | undefined;
let expiry: number | undefined;

function terminate(engine: Engine): void {
  // A cancelled initialization may finish after the next page is already open.
  void engine.worker.then(worker => worker.terminate()).catch(() => {});
}

export function releaseOcr(): void {
  window.clearTimeout(expiry);
  if (idle) terminate(idle);
  idle = undefined;
}

function acquire(language: string): Engine {
  if (idle?.language === language) {
    const reusable = idle;
    idle = undefined;
    window.clearTimeout(expiry);
    return reusable;
  }
  releaseOcr();
  const base = chrome.runtime.getURL("vendor/ocr/");
  const engine: Engine = {
    language,
    worker: createWorker(language === "eng" ? "eng" : [language, "eng"], OEM.LSTM_ONLY, {
      workerPath: base + "worker.min.js",
      corePath: base + "tesseract-core-lstm.wasm.js",
      langPath: base,
      workerBlobURL: false,
      errorHandler: error => engine.fail?.(error),
      logger: event => {
        if (event.status === "recognizing text") {
          engine.progress?.(t("ocrProgress", String(Math.round(event.progress * 100))));
        }
      },
    }),
  };
  return engine;
}

function prepare(bitmap: ImageBitmap | HTMLCanvasElement): HTMLCanvasElement {
  const ratio = Math.min(1, 3000 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
  canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export async function recognize(blob: Blob | HTMLCanvasElement, language: string, signal: AbortSignal, progress: Progress): Promise<string> {
  signal.throwIfAborted();
  const bitmap = blob instanceof HTMLCanvasElement ? blob : await createImageBitmap(blob);
  let canvas: HTMLCanvasElement;
  try {
    signal.throwIfAborted();
    canvas = prepare(bitmap);
  } finally {
    if (!(bitmap instanceof HTMLCanvasElement)) bitmap.close();
  }

  const engine = acquire(language);
  engine.progress = progress;
  const interrupted = new Promise<never>((_, reject) => { engine.fail = reject; });
  const abort = () => engine.fail?.(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  try {
    const worker = await Promise.race([engine.worker, interrupted]);
    signal.throwIfAborted();
    const result = await Promise.race([worker.recognize(canvas), interrupted]);
    signal.throwIfAborted();
    const text = recognizedText(result.data.text, language);
    releaseOcr();
    idle = engine;
    expiry = window.setTimeout(releaseOcr, IDLE_MS);
    return text;
  } catch (error) {
    terminate(engine);
    throw error;
  } finally {
    engine.progress = undefined;
    engine.fail = undefined;
    signal.removeEventListener("abort", abort);
    canvas.width = canvas.height = 0;
  }
}
