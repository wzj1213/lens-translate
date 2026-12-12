import { nativeTranslate, UnsupportedPair } from "@shared/nativeTranslator";
import type { Segment } from "@shared/types";
import type { Renderer } from "./render";
import type { SessionHandlers } from "./session";

export class NativePageSession {
  private readonly controller = new AbortController();
  private readonly queue: Segment[];
  private readonly results = new Map<string, string>();
  private readonly unavailable = new Set<string>();
  active = false;

  constructor(private renderer: Renderer, segments: Segment[], private handlers: SessionHandlers,
      private options: { targetLang: string }) {
    this.queue = [...segments];
  }

  start(): void {
    this.active = true;
    this.handlers.onBusy(true);
    void this.run();
  }

  append(segments: Segment[]): boolean {
    if (!this.active || !segments.length) return false;
    this.queue.push(...segments);
    return true;
  }

  cancel(): void {
    if (!this.active) return;
    this.active = false;
    this.controller.abort();
    this.handlers.onBusy(false);
  }

  private async run(): Promise<void> {
    let completed = 0;
    let failed = 0;
    let lastError = "";
    try {
      for (let i = 0; this.active && i < this.queue.length; i++) {
        const item = this.queue[i];
        const hint = item.sourceHint || document.documentElement.lang;
        const key = hint + "\n" + item.text;
        let translation = this.results.get(key);
        try {
          if (translation == null) {
            translation = await nativeTranslate(item.text, this.options.targetLang,
              hint, this.controller.signal, this.unavailable);
            this.results.set(key, translation);
          }
        } catch (error) {
          if (!this.active) return;
          if (!(error instanceof UnsupportedPair)) throw error;
          // Unsupported minority languages should not block the rest of an article.
          lastError = error.message;
          this.renderer.markError(item.id, lastError);
          failed++;
        }
        if (!this.active) return;
        if (translation != null) {
          this.renderer.applyTranslation(item.id, translation);
          completed++;
        }
        this.handlers.onProgress({ completed, total: this.queue.length, failed, concurrency: 1 });
      }
      if (!this.active) return;
      this.active = false;
      this.handlers.onBusy(false);
      this.handlers.onComplete({
        completed, total: this.queue.length, failed,
        ...(!completed && lastError ? { message: lastError } : {}),
      });
    } catch (error) {
      if (!this.active) return;
      this.active = false;
      this.handlers.onBusy(false);
      this.handlers.onFatal(error instanceof Error ? error.message : String(error));
    } finally {
      this.queue.length = 0;
      this.results.clear();
    }
  }
}
