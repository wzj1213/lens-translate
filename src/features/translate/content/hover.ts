import { translateText } from "@shared/translateText";
import type { Settings } from "@shared/types";
import { createId } from "@shared/util";
import { groupParagraphs, resetScanCaches, shouldSkipElement, toUnit } from "./paragraphGrouper";
import { isOwnUi } from "@content/selection-util";
import { formatContentError } from "@content/env";
import { Renderer } from "./render";

export class HoverTranslator {
  private hovered: Element | null = null;
  private translations = new Map<HTMLElement, { controller: AbortController; id: string }>();
  private renderer = new Renderer(block => this.remove(block));
  key: Settings["hoverKey"] = "off";
  private armed: Element | null = null;

  setTargetLang(language: string): void { this.renderer.setTargetLang(language); }

  private pointer = (event: PointerEvent) => {
    if (!event.isTrusted) return;
    this.hovered = event.composedPath().find(item => item instanceof Element) as Element ?? null;
  };
  private disarm = () => { this.armed = null; };
  private leave = () => { this.hovered = null; this.disarm(); };
  private down = (event: KeyboardEvent) => {
    if (!event.isTrusted || event.repeat) return;
    this.armed = event.key === this.key && !event.isComposing && !event.defaultPrevented &&
      !event.ctrlKey && !event.metaKey && !(event.altKey && event.shiftKey) ? this.hovered : null;
  };
  private up = (event: KeyboardEvent) => {
    if (!event.isTrusted || event.key !== this.key || !this.armed) return;
    const target = this.armed;
    this.disarm();
    if (target !== this.hovered || event.defaultPrevented || event.isComposing ||
        document.activeElement?.closest("input,textarea,[contenteditable]:not([contenteditable=false])")) return;
    if (!target.isConnected) return;
    const previous = target.closest<HTMLElement>("[data-lens-id]");
    if (previous && this.translations.has(previous)) {
      this.remove(previous);
      return;
    }
    if (isOwnUi(target) || shouldSkipElement(target)) return;
    const block = target.closest<HTMLElement>("p,li,blockquote,figcaption,h1,h2,h3,h4,h5,h6,dd,dt,div,td,th,summary");
    if (!block) return;
    if (block.dataset.lens) return;
    resetScanCaches();
    const nodes = groupParagraphs(block).get(block);
    const unit = nodes && toUnit(block, nodes);
    if (!unit) return;
    event.preventDefault();
    const { renderer } = this;
    const id = createId("hover");
    renderer.register(id, unit);
    const controller = new AbortController();
    this.translations.set(block, { controller, id });
    void translateText(unit.text, { signal: controller.signal }).then(text => {
      if (!controller.signal.aborted) renderer.applyTranslation(id, text);
    }).catch(error => {
      if (!controller.signal.aborted) renderer.markError(id, formatContentError(error));
    });
  };

  init(): void {
    document.addEventListener("pointerover", this.pointer, true);
    document.addEventListener("pointerleave", this.leave);
    document.addEventListener("pointerdown", this.disarm, true);
    document.addEventListener("keydown", this.down, true);
    document.addEventListener("keyup", this.up, true);
    window.addEventListener("blur", this.leave);
  }

  private remove(block: HTMLElement): void {
    const old = this.translations.get(block);
    if (!old) return;
    this.translations.delete(block);
    old.controller.abort();
    this.renderer.restore(old.id);
  }

  clear(): void {
    for (const block of this.translations.keys()) this.remove(block);
    this.disarm();
  }

  destroy(): void {
    this.clear();
    document.removeEventListener("pointerover", this.pointer, true);
    document.removeEventListener("pointerleave", this.leave);
    document.removeEventListener("pointerdown", this.disarm, true);
    document.removeEventListener("keydown", this.down, true);
    document.removeEventListener("keyup", this.up, true);
    window.removeEventListener("blur", this.leave);
  }
}
