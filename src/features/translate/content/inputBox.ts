import { t } from "@shared/i18n";
import { translateText } from "@shared/translateText";
import { getPageSettings } from "@shared/pageClient";
import { formatContentError } from "@content/env";
import { showToast } from "@content/toast";

type Edit = {
  original: string;
  translated: string;
  nodes?: Node[];
  html?: string;
  selection?: [number, number];
};
const edits = new WeakMap<HTMLElement, Edit>();
const pending = new Map<HTMLElement, AbortController>();

function plain(el: HTMLElement): el is HTMLTextAreaElement | HTMLInputElement {
  return el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement;
}

function focused(): HTMLElement | null {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  if (!(el instanceof HTMLElement) || el.closest("[inert],[aria-disabled=true],[aria-readonly=true],[data-lens-ui]")) return null;
  if (plain(el)) {
    if (el.matches(":disabled") || el.readOnly) return null;
    if (el instanceof HTMLInputElement && !/^(text|search|url|email)$/i.test(el.type)) return null;
    if (/(?:^|\s)(?:current-password|new-password|one-time-code|cc-\S+)(?:\s|$)/i.test(el.autocomplete)) return null;
    return el;
  }
  return el.isContentEditable ? el : null;
}

function read(el: HTMLElement): string {
  return plain(el) ? el.value : el.innerText ?? el.textContent ?? "";
}

export function cancelDrafts(): void {
  for (const controller of pending.values()) controller.abort();
  pending.clear();
}

export function undoInput(): boolean {
  const el = focused();
  if (!el) return false;
  const controller = pending.get(el);
  if (controller) {
    controller.abort();
    pending.delete(el);
    showToast(t("toastStopped"), "info", 1800);
    return true;
  }
  const edit = edits.get(el);
  if (!edit) return false;
  edits.delete(el);
  if (read(el) !== edit.translated || (edit.html != null && edit.html !== el.innerHTML)) return false;
  if (edit.nodes) {
    el.replaceChildren(...edit.nodes);
    notify(el);
  } else if (plain(el)) {
    write(el, edit.original);
    if (edit.selection) el.setSelectionRange(...edit.selection);
  }
  showToast(t("inputRestored"), "success", 1600);
  return true;
}

export function inputUndoKey(event: KeyboardEvent): void {
  if (event.isTrusted && !event.isComposing && !event.defaultPrevented && event.key === "Escape" && undoInput()) {
    event.preventDefault();
    event.stopPropagation();
  }
}

export async function translateFocusedInput(): Promise<void> {
  const target = focused();
  if (!target) { showToast(t("inputNeedDraft"), "info", 2600); return; }
  const original = read(target);
  const originalHtml = plain(target) ? undefined : target.innerHTML;
  const prefix = original.match(/^\s*\/([a-z]{2,3}(?:-[a-z]{2,4})?)\s+/i);
  const text = original.slice(prefix?.[0].length ?? 0).trim();
  if (!text) { showToast(t("toastNoText"), "info", 2200); return; }

  pending.get(target)?.abort();
  const controller = new AbortController();
  const { signal } = controller;
  pending.set(target, controller);
  const changed = () => {
    if (pending.get(target) !== controller) return;
    controller.abort();
    pending.delete(target);
    showToast(t("toastInputChanged"), "info", 3000);
  };
  const form = plain(target) ? target.form : target.closest("form");
  target.addEventListener("input", changed, { once: true, signal });
  form?.addEventListener("submit", changed, { once: true, signal });
  form?.addEventListener("reset", changed, { once: true, signal });
  const watcher = new MutationObserver(changed);
  watcher.observe(target, {
    attributes: true,
    attributeFilter: ["type", "disabled", "readonly", "autocomplete", "contenteditable", "aria-readonly", "aria-disabled"],
    childList: !plain(target), characterData: !plain(target), subtree: !plain(target),
  });
  const cleanup = () => {
    watcher.disconnect();
    target.removeEventListener("input", changed);
    form?.removeEventListener("submit", changed);
    form?.removeEventListener("reset", changed);
  };
  signal.addEventListener("abort", cleanup, { once: true });
  showToast(t("translating"), "info", 4000);
  try {
    const settings = await getPageSettings();
    signal.throwIfAborted();
    const translated = await translateText(text, { settings, targetLang: prefix?.[1] || settings.writingLang,
      sourceHint: "", signal });
    if (signal.aborted) return;
    if (!target.isConnected || focused() !== target || read(target) !== original ||
        (originalHtml != null && target.innerHTML !== originalHtml)) {
      showToast(t("toastInputChanged"), "info", 3000);
    } else if (translated.trim() && translated !== original) {
      const edit: Edit = { original, translated };
      if (!plain(target)) edit.nodes = Array.from(target.childNodes);
      else if (target.selectionStart != null && target.selectionEnd != null) {
        edit.selection = [target.selectionStart, target.selectionEnd];
      }
      cleanup();
      pending.delete(target);
      write(target, translated);
      // A site can normalize or reject an edit synchronously in its input handler.
      // Do not let Undo overwrite a new, unrelated draft.
      const expected = target instanceof HTMLInputElement ? translated.replace(/[\r\n]/g, "") : translated;
      if (read(target).replace(/\r\n?/g, "\n") !== expected.replace(/\r\n?/g, "\n")) {
        edits.delete(target);
        showToast(t("toastInputChanged"), "info", 3000);
        return;
      }
      edit.translated = read(target);
      if (!plain(target)) edit.html = target.innerHTML;
      edits.set(target, edit);
      showToast(t("inputUndoHint"), "success", 3200);
    }
  } catch (error) {
    if (!signal.aborted) showToast(formatContentError(error), "error", 4000);
  } finally {
    cleanup();
    signal.removeEventListener("abort", cleanup);
    if (pending.get(target) === controller) pending.delete(target);
  }
}

function notify(el: HTMLElement): void {
  el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertReplacementText" }));
}

function write(el: HTMLElement, text: string): void {
  if (plain(el)) {
    // Use the native setter so controlled inputs also see a value change.
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, text);
    else el.value = text;
    notify(el);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  } else {
    el.innerText = text;
    notify(el);
  }
}
