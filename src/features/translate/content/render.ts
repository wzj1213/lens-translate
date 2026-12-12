import { styleTranslationRoot } from "@content/styles";
import { bcp47For } from "@shared/constants";
import { t } from "@shared/i18n";
import type { DisplayMode, Segment } from "@shared/types";
import { normalizeText } from "@shared/util";
import { languageHint, nearestBlock, openShadowRoots, shouldSkipElement, type ParaUnit, type RenderMode } from "./paragraphGrouper";

interface AttributeEdit {
  host: HTMLElement;
  name: string;
  before: string | null;
  after: string;
}

interface RenderRecord {
  id: string;
  unit: ParaUnit;
  tr: HTMLElement | null;
  source: string[];
  written: string[] | null;
  attributes: AttributeEdit[];
  releaseStyles?: () => void;
  state: "pending" | "translated" | "failed";
}

const marker = "[data-lens-id]";

/** One owner for each DOM edit. Only undo a value if it is still ours. */
export class Renderer {
  private records = new Map<string, RenderRecord>();
  private observer: MutationObserver | null = null;
  private displayMode: DisplayMode = "bilingual";
  private langTag: string | null = null;
  appliedCount = 0;
  failedCount = 0;

  constructor(private onChange?: (block: HTMLElement) => void,
      private onActive?: (active: boolean) => void) {}

  setDisplayMode(mode: DisplayMode): void {
    if (mode === this.displayMode) return;
    this.displayMode = mode;
    for (const record of this.records.values()) {
      const { tr, state, unit } = record;
      if (!tr || !this.current(record)) continue;
      if (state === "translated" && mode === "replace") this.hideSource(record);
      else this.showSource(record);
      tr.className = this.trClass(unit.renderMode);
      if (state === "pending") tr.classList.add("lens-pending");
      if (state === "failed") tr.classList.add("lens-error");
    }
  }

  setTargetLang(lang: string): void {
    this.langTag = bcp47For(lang);
  }

  get size(): number {
    return this.records.size;
  }

  register(id: string, unit: ParaUnit): void {
    const { block, renderMode } = unit;
    const record: RenderRecord = {
      id, unit, tr: null, state: "pending", attributes: [], written: null,
      source: unit.nodes.map(node => node.data),
    };
    if (renderMode !== "swap") record.releaseStyles = styleTranslationRoot(block);
    block.dataset.lensId = id;
    block.dataset.lens = renderMode === "attribute" ? "attr" : renderMode === "swap" ? "swap" : "1";
    if (renderMode === "block" || renderMode === "inline") {
      const tr = this.createTr(renderMode);
      tr.classList.add("lens-pending");
      tr.setAttribute("aria-busy", "true");
      tr.setAttribute("aria-label", t("labelPending"));
      this.insert(unit, tr);
      record.tr = tr;
    }
    this.records.set(id, record);
    if (this.records.size === 1) this.onActive?.(true);
    this.watch(block);
  }

  applyTranslation(id: string, translated: string): void {
    const record = this.records.get(id);
    if (!record || record.state !== "pending" || !translated.trim() || !this.current(record)) return;
    const { unit, tr } = record;
    const original = normalizeText(unit.text);
    if (normalizeText(translated).toLowerCase() === original.toLowerCase()) {
      tr?.remove();
      record.tr = null;
    } else if (unit.renderMode === "attribute") {
      this.writeAttribute(record, unit.block, "title", original + "\n" + t("badge") + ": " + translated);
      if (!unit.block.hasAttribute("aria-label")) {
        this.writeAttribute(record, unit.block, "aria-label", original + ", " + translated);
      }
    } else if (unit.renderMode === "swap") {
      // Keep labels inside their original button/link and preserve its handlers.
      this.hideSource(record, translated);
      const host = unit.nodes[0]?.parentElement ?? unit.block;
      if (!host.hasAttribute("title")) this.writeAttribute(record, host, "title", original);
    } else if (tr) {
      tr.textContent = translated;
      tr.className = this.trClass(unit.renderMode);
      tr.removeAttribute("aria-busy");
      tr.removeAttribute("aria-label");
      if (this.displayMode === "replace") this.hideSource(record);
    }
    record.state = "translated";
    this.appliedCount++;
  }

  markError(id: string, message: string): void {
    const record = this.records.get(id);
    if (!record || record.state !== "pending" || !this.current(record)) return;
    const { unit, tr } = record;
    record.state = "failed";
    this.failedCount++;
    if (unit.renderMode === "attribute") {
      this.writeAttribute(record, unit.block, "title", normalizeText(unit.text) + "\n" + message);
    } else if (tr) {
      tr.textContent = t("labelError");
      tr.className = this.trClass(unit.renderMode) + " lens-error";
      tr.title = message;
      tr.removeAttribute("aria-busy");
      tr.removeAttribute("aria-label");
    }
  }

  unresolvedSegments(): Segment[] {
    const out: Segment[] = [];
    for (const record of this.records.values()) {
      if (record.state === "pending" && this.current(record)) {
        const sourceHint = languageHint(record.unit.block);
        out.push({ id: record.id, text: record.unit.text, ...(sourceHint ? { sourceHint } : {}) });
      }
    }
    return out;
  }

  takeFailed(): ParaUnit[] {
    const units: ParaUnit[] = [];
    for (const record of this.records.values()) {
      if (record.state !== "failed" || !this.current(record)) continue;
      this.release(record);
      units.push(record.unit);
    }
    return units;
  }

  dropUnresolved(): void {
    for (const record of this.records.values()) {
      if (record.state === "pending") this.release(record);
    }
  }

  restore(id: string): void {
    const record = this.records.get(id);
    if (record) this.release(record);
  }

  restoreAll(): void {
    this.stopWatching();
    for (const record of this.records.values()) this.release(record);
  }

  /** Late model responses must never paint over a recycled list row. */
  private current(record: RenderRecord): boolean {
    const { unit, tr, id } = record;
    const expected = record.written ?? record.source;
    if (unit.block.isConnected && unit.block.dataset.lensId === id &&
        (!tr || tr.parentNode === unit.block) &&
        unit.nodes.every((node, i) => unit.block.contains(node) && node.data === expected[i])) return true;
    this.release(record);
    this.onChange?.(unit.block);
    return false;
  }

  private release(record: RenderRecord): void {
    const { id, tr, unit, state } = record;
    if (!this.records.delete(id)) return;
    if (state === "translated") this.appliedCount--;
    if (state === "failed") this.failedCount--;
    tr?.remove();
    record.releaseStyles?.();
    this.showSource(record);
    for (const { host, name, before, after } of record.attributes) {
      if (host.getAttribute(name) !== after) continue;
      if (before == null) host.removeAttribute(name);
      else host.setAttribute(name, before);
    }
    if (unit.block.dataset.lensId === id) {
      delete unit.block.dataset.lens;
      delete unit.block.dataset.lensId;
    }
    if (!this.records.size) {
      this.stopWatching();
      this.onActive?.(false);
    }
  }

  private hasShadowRecords = false;
  private shadowRoots = new WeakSet<ShadowRoot>();

  private watch(block: HTMLElement): void {
    const options = { childList: true, subtree: true, characterData: true };
    if (!this.observer) {
      this.observer = new MutationObserver(changes => this.onMutations(changes));
      this.observer.observe(document, options);
    }
    let root = block.getRootNode();
    while (root instanceof ShadowRoot && !this.shadowRoots.has(root)) {
      this.hasShadowRecords = true;
      this.observer.observe(root, options);
      this.shadowRoots.add(root);
      root = root.host.getRootNode();
    }
  }

  private stopWatching(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.hasShadowRecords = false;
    this.shadowRoots = new WeakSet();
  }

  /** Inspect only the affected records, even on pages with thousands of paragraphs. */
  private onMutations(changes: MutationRecord[]): void {
    const dirty = new Set<RenderRecord>();
    const check = (el: Element | null) => {
      const record = this.records.get(el?.getAttribute("data-lens-id") ?? "");
      if (record && record.unit.block === el) dirty.add(record);
    };
    for (const { target, removedNodes, addedNodes } of changes) {
      const parent = target instanceof Element ? target : target.parentElement;
      if (parent?.closest("[data-lens-ui]")) continue;
      const owner = parent?.closest(marker) ?? null;
      check(owner);
      for (const node of removedNodes) {
        if (!(node instanceof Element) || node.isConnected) continue;
        check(node);
        node.querySelectorAll(marker).forEach(check);
        if (this.hasShadowRecords) {
          for (const root of openShadowRoots(node)) root.querySelectorAll(marker).forEach(check);
        }
      }
      // Streaming pages also append text without replacing the original node.
      if (!owner) continue;
      const record = this.records.get(owner.getAttribute("data-lens-id") ?? "");
      if (record?.unit.block !== owner) continue;
      for (const node of addedNodes) {
        if (!node.isConnected || (node instanceof Element && node.hasAttribute("data-lens-ui"))) continue;
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        let item = node instanceof Text ? node : walker.nextNode();
        while (item instanceof Text) {
          if (item.data.trim() && !record.unit.nodes.includes(item) &&
              nearestBlock(item) === owner && !shouldSkipElement(item.parentElement)) {
            this.release(record);
            this.onChange?.(record.unit.block);
            break;
          }
          item = walker.nextNode();
        }
        if (!this.records.has(record.id)) break;
      }
    }
    for (const record of dirty) {
      if (this.records.has(record.id)) this.current(record);
    }
  }

  private writeAttribute(record: RenderRecord, host: HTMLElement, name: string, after: string): void {
    record.attributes.push({ host, name, before: host.getAttribute(name), after });
    host.setAttribute(name, after);
  }

  private hideSource(record: RenderRecord, first = ""): void {
    if (record.written) return;
    record.written = record.unit.nodes.map((node, index) => {
      const value = index === 0 ? first : "";
      node.data = value;
      return value;
    });
  }

  private showSource(record: RenderRecord): void {
    const written = record.written;
    if (!written) return;
    record.unit.nodes.forEach((node, i) => {
      if (node.data === written[i] && record.unit.block.contains(node)) node.data = record.source[i];
    });
    record.written = null;
  }

  private trClass(mode: RenderMode): string {
    if (this.displayMode === "replace") return "lens-replace";
    return mode === "inline" ? "lens-inline" : "lens-block";
  }

  private createTr(mode: RenderMode): HTMLElement {
    const tr = document.createElement("span");
    tr.className = this.trClass(mode);
    tr.dataset.lensUi = "tr";
    tr.setAttribute("translate", "no");
    tr.setAttribute("dir", "auto");
    if (this.langTag) tr.setAttribute("lang", this.langTag);
    return tr;
  }

  private insert(unit: ParaUnit, tr: HTMLElement): void {
    // Insert after the text, before any nested lists, figures or button rows.
    let anchor: Node | null = unit.nodes.at(-1) ?? null;
    while (anchor && anchor.parentNode !== unit.block) anchor = anchor.parentNode;
    unit.block.insertBefore(tr, anchor?.nextSibling ?? null);
  }
}
