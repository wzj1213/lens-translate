import { contactRanges } from "@shared/privacy";
import { normalizeText } from "@shared/util";

export interface SelectionInfo {
  text: string;
  rect: DOMRect;
  sentence?: string;
}

/** Text selected inside an extension control belongs to the control. */
export function isOwnUi(target: EventTarget | Node | null): boolean {
  const node = target as Node | null;
  if (!node) return false;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return Boolean(el?.closest?.("[data-lens-ui]"));
}

/** Automatic selection UI should not compete with an editor's own controls. */
export function isEditableSelection(): boolean {
  if (document.designMode?.toLowerCase() === "on") return true;
  const selection = window.getSelection();
  return [selection?.anchorNode, selection?.focusNode].some((node) => {
    const el = node?.nodeType === Node.ELEMENT_NODE ? node as Element : node?.parentElement;
    if (el?.closest("input, textarea")) return true;
    const editable = el?.closest("[contenteditable]")?.getAttribute("contenteditable")?.toLowerCase();
    return editable === "" || editable === "true" || editable === "plaintext-only";
  });
}

const SIDE_CHARS = 260;
// Look past a cutoff to recognize a full address before splitting on a dot.
const LOOKAHEAD = SIDE_CHARS + 400;
const STOP = "p,li,blockquote,td,th,figcaption,h1,h2,h3,h4,h5,h6,div,section,article,br,hr";
const EXCLUDE = "[data-lens-ui],script,style,form,input,select,textarea,button,[hidden],[inert],[aria-hidden=true]," +
  "[contenteditable],[translate=no],.notranslate,template,noscript,pre,svg,canvas,iframe,details:not([open])";

function hidden(element: Element): boolean {
  if (element.matches(EXCLUDE)) return true;
  const style = getComputedStyle(element);
  return style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" ||
    style.contentVisibility === "hidden" || style.opacity === "0" || style.fontSize === "0px";
}

/** Walk out from the selection, without cloning a potentially huge container. */
function nearbyText(block: Element, node: Node, offset: number, left: boolean): string {
  const step = (from: Node): Node | null => {
    for (let cur: Node | null = from; cur && cur !== block; cur = cur.parentNode) {
      const next: Node | null = left ? cur.previousSibling : cur.nextSibling;
      if (next) return next;
    }
    return null;
  };
  let text = "";
  let next: Node | null;
  if (node instanceof Text) {
    text = left ? node.data.slice(Math.max(0, offset - LOOKAHEAD), offset) : node.data.slice(offset, offset + LOOKAHEAD);
    next = step(node);
  } else {
    next = node.childNodes[left ? offset - 1 : offset] ?? step(node);
  }
  for (let i = 0; next && i < 80 && text.length < LOOKAHEAD && !/[!?。！？\n]/.test(text); i++) {
    if (next instanceof Element && !hidden(next)) {
      if (next.matches(STOP)) break;
      const child = left ? next.lastChild : next.firstChild;
      if (child) { next = child; continue; }
    } else if (next instanceof Text) {
      text = left ? next.data.slice(-LOOKAHEAD) + text : text + next.data.slice(0, LOOKAHEAD);
    }
    next = step(next);
  }
  // A neighbouring address is not part of the selected text. Keep the
  // useful words up to it, without treating "name@example" as a sentence.
  const contacts = contactRanges(text);
  if (contacts.length) {
    text = left ? text.slice(contacts.at(-1)!.end) : text.slice(0, contacts[0].start);
  }
  return left ? text.slice(-SIDE_CHARS).split(/[.!?。！？\n]/).pop() ?? ""
    : text.slice(0, SIDE_CHARS).split(/[.!?。！？\n]/)[0];
}

function context(range: Range, selected: string): string | undefined {
  if (selected.includes("\n") || selected.length > 80 || selected.split(/\s+/).length > 6 || isEditableSelection()) return;
  const element = (n: Node) => n instanceof Element ? n : n.parentElement;
  const block = element(range.startContainer)?.closest(STOP);
  if (!block || !block.contains(range.endContainer)) return;
  const seen = new Set<Element>();
  for (const node of [range.startContainer, range.endContainer]) {
    for (let el = element(node); el && !seen.has(el); el = el.parentElement) {
      if (hidden(el)) return;
      seen.add(el);
    }
  }
  const left = nearbyText(block, range.startContainer, range.startOffset, true);
  const right = nearbyText(block, range.endContainer, range.endOffset, false);
  // Range.toString() also includes CSS-hidden descendants. Only use the
  // rendered selection, preserving the trailing space of a double click.
  const sentence = normalizeText(left + selected + right);
  return sentence === normalizeText(selected) ? undefined : sentence;
}

export function getSelectionInfo(): SelectionInfo | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const selected = selection.toString().replace(/\r\n?/g, "\n");
  const text = selected.trim();
  if (text.length < 1 || text.length > 8000) return null;
  if (isOwnUi(selection.anchorNode) || isOwnUi(selection.focusNode)) return null;

  const range = selection.getRangeAt(0);
  const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
  const rect = (rects[rects.length - 1] ?? range.getBoundingClientRect()) as DOMRect;
  if (!rect || rect.width === 0 || rect.height === 0) return null;
  return { text, rect, sentence: context(range, selected) };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function positionFloating(
  element: HTMLElement,
  rect: DOMRect,
  options: { gap: number; preferred: "above" | "below" },
): void {
  const gap = options.gap;
  const width = element.offsetWidth || 320;
  const height = element.offsetHeight || 120;
  const minEdge = 10;
  const left = clamp(
    rect.left + rect.width / 2 - width / 2,
    minEdge,
    Math.max(minEdge, window.innerWidth - width - minEdge),
  );
  const below = rect.bottom + gap;
  const above = rect.top - height - gap;
  const fitsBelow = below + height <= window.innerHeight - minEdge;
  const fitsAbove = above >= minEdge;
  let top = options.preferred === "above" && fitsAbove ? above : below;
  if (!fitsBelow && fitsAbove) top = above;
  top = clamp(top, minEdge, Math.max(minEdge, window.innerHeight - height - minEdge));
  element.style.left = `${left}px`;
  element.style.top = `${top}px`;
}
