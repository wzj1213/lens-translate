import { TARGET_LANGUAGES, bcp47For } from "@shared/constants";
import { applyDocTheme } from "@shared/theme";
import type { ThemeMode } from "@shared/types";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { getPageSettings } from "@shared/pageClient";
import { applyI18n, t } from "@shared/i18n";
import { translateText } from "@shared/translateText";
import { fetchFile, isPdf, validateFile } from "./files";
import { watchImages } from "./imageQueue";
import { openPdf, renderPdf } from "./pdf";
import { recognize, releaseOcr } from "./ocr";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => el<HTMLButtonElement>(id);
const source = el<HTMLTextAreaElement>("source");
const result = el("result");
const file = el<HTMLInputElement>("file");
const image = el<HTMLImageElement>("image");
const pageField = el<HTMLInputElement>("pageNumber");
const language = el<HTMLSelectElement>("ocrLang");
const target = el<HTMLSelectElement>("target");
const mode = new URLSearchParams(location.search);
const imageMode = mode.get("mode") === "image" || location.pathname.endsWith("/image.html");
let pdf: PDFDocumentProxy | undefined;
let picture: Blob | undefined;
let imageUrl = "";
let pageNumber = 1;
let pageText = "";
let zoom = 100;
type Task = "readerLoading" | "ocrLoading" | "translating";
let task: { type: Task; controller: AbortController } | null = null;
let targetOverride = "";
let defaultTarget = "";
let scanned = false;
let pasted = false;
let retry: (() => void) | undefined;

applyI18n();
const systemTheme = matchMedia("(prefers-color-scheme: dark)");
let theme: ThemeMode = "system";
function paintTheme(): void {
  applyDocTheme(theme === "system" ? systemTheme.matches ? "dark" : "light" : theme);
}
paintTheme();
systemTheme.addEventListener("change", paintTheme);
let revision = 0;
async function refreshPreferences(): Promise<void> {
  const current = ++revision;
  const settings = await getPageSettings().catch(() => null);
  if (settings && revision === current) {
    if (defaultTarget !== settings.targetLang) {
      defaultTarget = settings.targetLang;
      populateTargets();
    }
    theme = settings.theme;
    paintTheme();
  }
}
void refreshPreferences();
window.addEventListener("focus", refreshPreferences);
chrome.runtime.onMessage.addListener(message => {
  if (message?.type === "READER_SETTINGS_CHANGED") void refreshPreferences();
});
document.documentElement.lang = chrome.i18n.getUILanguage();
result.dataset.empty = t("readerResultPlaceholder");
el("shortcut").textContent = /Mac/.test(navigator.platform) ? "⌘ O  ·  ⌘ V" : "Ctrl + O  ·  Ctrl + V";

function status(message: string, tone: "info" | "error" = "info"): void {
  el("status").textContent = message;
  el("status").dataset.tone = tone;
}

function populateTargets(): void {
  const languages = new Set([defaultTarget, ...TARGET_LANGUAGES, targetOverride]);
  languages.delete("");
  target.replaceChildren(...[...languages].map(language => new Option(language, language)));
  const value = targetOverride || defaultTarget;
  if (value && value !== target.dataset.active) {
    target.dataset.active = value;
    if (task?.type === "translating" || result.textContent) resetTranslation();
  }
  target.value = value;
}

function resetTranslation(): void {
  if (task?.type === "translating") stop();
  result.textContent = "";
  if (source.value.trim()) {
    retry = undefined;
    status(t("readerRetarget"));
  }
  update();
}

function update(): void {
  source.readOnly = task?.type === "readerLoading";
  target.disabled = !defaultTarget || Boolean(task && task.type !== "translating");
  button("translate").disabled = !source.value.trim() || Boolean(task);
  button("copySource").disabled = !source.value.trim();
  button("copyResult").disabled = !result.textContent || Boolean(task);
  button("fullPage").hidden = !pageText;
  button("showOcr").hidden = !pageText || !el("ocrControls").hidden;
  button("retry").hidden = !retry || Boolean(task);
  button("fullPage").disabled = Boolean(task);
  button("recognize").disabled = Boolean(task);
  button("cancel").hidden = !task;
  el("reading").setAttribute("aria-busy", String(Boolean(task)));
}

function stop(): void {
  retry = undefined;
  if (task?.type === "translating") result.textContent = "";
  task?.controller.abort();
  task = null;
  update();
}

async function run(type: Task, work: (signal: AbortSignal) => Promise<void>): Promise<void> {
  stop();
  const controller = new AbortController();
  task = { type, controller };
  update();
  status(t(type));
  try {
    await work(controller.signal);
  } catch (error) {
    if (controller.signal.aborted) return;
    const reason = error instanceof Error ? error.message : String(error);
    if (pdf && el("sheet").hidden) retry = () => { void showPage(pageNumber); };
    else if (type === "translating") {
      result.textContent = "";
      retry = () => { void translate(); };
    } else if (type === "ocrLoading") retry = () => { void readImage(); };
    status(reason || t("toastFailed"), "error");
  } finally {
    if (task?.controller === controller) {
      task = null;
      update();
    }
  }
}

function setZoom(value: number): void {
  zoom = Math.min(300, Math.max(50, value));
  el("preview").style.setProperty("--zoom", zoom + "%");
  button("fit").textContent = zoom + "%";
  button("smaller").disabled = zoom === 50;
  button("larger").disabled = zoom === 300;
}

function clearText(): void {
  source.value = "";
  el("reading").scrollTop = 0;
  result.textContent = "";
  pageText = "";
  scanned = false;
  el("regions").replaceChildren();
  el("sheet").hidden = true;
  el("ocrControls").hidden = true;
  el("preview").scrollTo(0, 0);
  update();
}

function resetDocument(): void {
  stop();
  releaseOcr();
  if (pdf) void pdf.loadingTask.destroy().catch(() => {});
  pdf = undefined;
  picture = undefined;
  if (targetOverride) {
    targetOverride = "";
    populateTargets();
  }
  pasted = false;
  pageNumber = 1;
  if (imageUrl) URL.revokeObjectURL(imageUrl);
  const canvas = el<HTMLCanvasElement>("canvas");
  canvas.width = canvas.height = 0;
  imageUrl = "";
  image.removeAttribute("src");
  image.hidden = true;
  el("workspace").hidden = true;
  el("welcome").hidden = false;
  el("pages").hidden = true;
  clearText();
  setZoom(100);
}

async function translate(): Promise<void> {
  const text = source.value.trim();
  if (!text) return;
  result.textContent = "";
  const hint = scanned ? ({ eng: "en", chi_sim: "zh", jpn: "ja" }[language.value]) : "";
  await run("translating", async signal => {
    const lang = targetOverride || defaultTarget;
    result.lang = bcp47For(lang) ?? "";
    const output = await translateText(text, {
      targetLang: lang || undefined, sourceHint: hint, signal,
      onDelta: chunk => {
        if (signal.aborted) return;
        const tail = result.lastChild;
        if (tail instanceof Text) tail.appendData(chunk);
        else result.append(chunk);
      },
    });
    signal.throwIfAborted();
    result.textContent = output;
    status(t("panelTranslated"));
  });
}

function selectText(text: string): void {
  scanned = false;
  source.value = text;
  el("reading").scrollTop = 0;
  void translate();
}

async function readImage(): Promise<void> {
  const input = picture ?? (!el("sheet").hidden ? el<HTMLCanvasElement>("canvas") : undefined);
  if (!input) return;
  const selected = language.value;
  await run("ocrLoading", async signal => {
    const text = await recognize(input, selected, signal, message => { if (!signal.aborted) status(message); });
    signal.throwIfAborted();
    if (!text) { status(t("ocrEmpty"), "error"); return; }
    scanned = true;
    source.value = text;
    result.textContent = "";
    el("regions").querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
    // Pasted screenshots always stay local until the user clicks Translate.
    // If preferences cannot be read, err on the side of reviewing the text.
    const settings = pasted ? null : await getPageSettings().catch(() => null);
    signal.throwIfAborted();
    if (!settings || settings.reviewOcr) {
      status(t("readerReview"));
      return;
    }
    await translate();
  });
}

async function showPage(number: number): Promise<void> {
  const doc = pdf;
  if (!doc) return;
  if (!Number.isInteger(number) || number < 1 || number > doc.numPages) {
    pageField.value = String(pageNumber);
    return;
  }
  pageNumber = number;
  pageField.value = String(number);
  pageField.max = String(doc.numPages);
  el("pageTotal").textContent = "/ " + doc.numPages;
  button("prev").disabled = number === 1;
  button("next").disabled = number === doc.numPages;
  clearText();
  await run("readerLoading", async signal => {
    const page = await doc.getPage(number);
    signal.throwIfAborted();
    const view = await renderPdf(page, signal, text => {
      if (doc === pdf && number === pageNumber) selectText(text);
    });
    signal.throwIfAborted();
    view.canvas.id = "canvas";
    el("canvas").replaceWith(view.canvas);
    el("regions").replaceChildren(view.regions);
    el("sheet").hidden = false;
    pageText = view.text;
    el("ocrControls").hidden = view.hasText;
    button("recognize").textContent = t("readerScan");
    source.placeholder = t(view.hasText ? "readerSourcePlaceholder" : "readerScanPlaceholder");
    status(t(view.hasText ? "readerPick" : "readerNoText"));
  });
}

async function display(blob: Blob, pdfMode: boolean, name: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  el("filename").textContent = name;
  el("filename").title = name;
  if (pdfMode) {
    const doc = await openPdf(new Uint8Array(await blob.arrayBuffer()), signal);
    if (signal.aborted) { void doc.loadingTask.destroy().catch(() => {}); return; }
    pdf = doc;
  } else {
    imageUrl = URL.createObjectURL(blob);
    image.src = imageUrl;
    try { await image.decode(); }
    catch { throw new Error(t("readerImageFailed")); }
    signal.throwIfAborted();
    picture = blob;
  }
  el("welcome").hidden = true;
  el("workspace").hidden = false;
  el("pages").hidden = !pdfMode;
  if (pdfMode) await showPage(1);
  else {
    image.hidden = false;
    el("ocrControls").hidden = false;
    button("recognize").textContent = t("ocrRead");
    source.placeholder = t("readerScanPlaceholder");
    await readImage();
  }
}

function openLocal(selected: File, fromClipboard = false): void {
  try { validateFile(selected, imageMode); }
  catch (error) { status((error as Error).message, "error"); return; }
  resetDocument();
  pasted = fromClipboard;
  const name = fromClipboard ? t("readerClipboard") : selected.name;
  void run("readerLoading", signal => display(selected, isPdf(selected), name, signal));
}

function openRemote(url: string, pdfMode: boolean): void {
  resetDocument();
  if (!url) { status(t("readerUseFile"), "error"); return; }
  void run("readerLoading", async signal => {
    const blob = await fetchFile(url, pdfMode, signal);
    const name = url.startsWith("data:") ? t("imageTitle") : new URL(url).pathname.split("/").pop();
    await display(blob, pdfMode, name || (pdfMode ? "PDF" : t("imageTitle")), signal);
  });
}

async function copy(value: string): Promise<void> {
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    status(t("readerCopied"));
  } catch { status(t("toastCopyFailed"), "error"); }
}

function cancel(): void {
  if (!task) return;
  const retryPage = pdf && el("sheet").hidden;
  stop();
  if (retryPage) {
    retry = () => { void showPage(pageNumber); };
    update();
  }
  status(t("toastStopped"));
}

button("showOcr").onclick = () => {
  el("ocrControls").hidden = false;
  update();
  language.focus();
};
button("retry").onclick = () => retry?.();
button("settings").onclick = () => { void chrome.runtime.openOptionsPage(); };
button("open").onclick = button("drop").onclick = () => file.click();
button("translate").onclick = () => { void translate(); };
button("recognize").onclick = () => { void readImage(); };
button("prev").onclick = () => { void showPage(pageNumber - 1); };
button("next").onclick = () => { void showPage(pageNumber + 1); };
button("fullPage").onclick = () => {
  el("regions").querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
  selectText(pageText);
};
button("cancel").onclick = cancel;
button("copySource").onclick = () => { void copy(source.value); };
button("copyResult").onclick = () => { void copy(result.textContent ?? ""); };
button("smaller").onclick = () => setZoom(zoom - 25);
button("larger").onclick = () => setZoom(zoom + 25);
button("fit").onclick = () => setZoom(100);
pageField.onchange = () => {
  if (Number(pageField.value) !== pageNumber || el("sheet").hidden) void showPage(Number(pageField.value));
  else pageField.value = String(pageNumber);
};
pageField.onkeydown = event => {
  if (event.key === "Enter") pageField.blur();
  if (event.key === "Escape") { pageField.value = String(pageNumber); pageField.blur(); }
};
target.onchange = () => {
  if (!target.value || target.value === target.dataset.active) return;
  targetOverride = target.value === defaultTarget ? "" : target.value;
  target.dataset.active = target.value;
  resetTranslation();
};
language.onchange = () => {
  releaseOcr();
  if (picture || scanned) void readImage();
  else if (task) cancel();
};
source.oninput = () => {
  stop();
  result.textContent = "";
  status("");
  update();
};
file.onchange = () => {
  const selected = file.files?.[0];
  file.value = "";
  if (selected) openLocal(selected);
};

document.addEventListener("keydown", event => {
  if (event.defaultPrevented || event.isComposing) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "o") {
    event.preventDefault();
    file.click();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !button("translate").disabled) {
    event.preventDefault();
    void translate();
    return;
  }
  if (event.key === "Escape" && event.target !== pageField && event.target !== language && event.target !== target) { cancel(); return; }
  if (event.target instanceof Element && event.target.closest("input,textarea,select,[contenteditable]")) return;
  if (!pdf || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
    event.preventDefault();
    void showPage(pageNumber + (event.key === "ArrowRight" ? 1 : -1));
  }
});

// Read only a deliberately pasted image. Preserve normal text editing.
document.addEventListener("paste", event => {
  if (event.defaultPrevented || !event.clipboardData) return;
  const data = event.clipboardData;
  if (event.target === source && data.types.includes("text/plain")) return;
  const selected = Array.from(data.files).find(item => item.type.startsWith("image/"));
  if (!selected) return;
  event.preventDefault();
  openLocal(selected, true);
});

document.addEventListener("dragover", event => {
  if (!event.dataTransfer?.types.includes("Files")) return;
  event.preventDefault();
  document.body.classList.add("dragging");
});
document.addEventListener("dragleave", event => {
  if (!event.relatedTarget) document.body.classList.remove("dragging");
});
document.addEventListener("drop", event => {
  event.preventDefault();
  document.body.classList.remove("dragging");
  const selected = event.dataTransfer?.files[0];
  if (selected) openLocal(selected);
});

if (imageMode) {
  el("title").textContent = document.title = t("imageTitle");
  el("dropTitle").textContent = t("readerImageDrop");
  el("help").textContent = t("imageStart");
  file.accept = "image/*";
  watchImages(Number(mode.get("tab")) || undefined,
    () => { resetDocument(); status(""); }, url => openRemote(url, false));
} else {
  const remote = new URLSearchParams(location.hash.slice(1)).get("pdf");
  if (remote) {
    history.replaceState(null, "", location.pathname);
    openRemote(remote, true);
  }
}
window.addEventListener("pagehide", resetDocument);
