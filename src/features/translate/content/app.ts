import { SelectionBar, SELECTION_BAR_CSS } from "@content/selection-bar";
import { selectionModeFor } from "@shared/selectionRules";
import { SETTINGS_KEY } from "@shared/constants";
import { shouldSkipTranslation } from "@shared/langDetect";
import { loadSettings, normalizeSettings, saveSettings } from "@shared/settings";
import { isAutoOnFor, setAutoForHost } from "@shared/siteRules";
import type { ContentCommand, PageStatus, Segment, Settings } from "@shared/types";
import { createId } from "@shared/util";
import { collectPrioritized } from "@features/translate/content/collect";
import { ensureExtensionContext, formatContentError, isTopFrame } from "@content/env";
import { FloatingBubble } from "@features/translate/content/bubble";
import { CaptionTranslator } from "./captions";
import { HoverTranslator } from "./hover";
import { inputUndoKey, undoInput, translateFocusedInput } from "@features/translate/content/inputBox";
import { paragraphText, setTranslateUiText, shouldSkipElement, type ParaUnit } from "@features/translate/content/paragraphGrouper";
import { Renderer } from "@features/translate/content/render";
import { SelectionTranslator } from "@features/translate/content/selection";
import { NativePageSession } from "./nativeSession";
import { PageSession } from "@features/translate/content/session";
import { addStyles, applyTheme, injectStyles } from "@content/styles";
import { hideToast, showToast } from "@content/toast";
import { AutoTranslator, isPageVisible } from "@features/translate/content/observer";

/** Give up re-submitting segments a dying session dropped after this many tries. */
const MAX_RESUBMITS = 2;

/**
 * How a batch of segments was requested. "manual" is the first wave of an
 * explicit page translation, "sweep" its follow-up waves (same toasts, minus the
 * per-wave submit notice), "auto" is the scroll-driven observer.
 */
type SubmitMode = "manual" | "sweep" | "auto";

const isUserInitiated = (mode: SubmitMode): boolean => mode !== "auto";

export class TranslatorApp {
  private settings: Settings | null = null;
  private readonly renderer = new Renderer(block => this.auto.refresh(block));
  private readonly captions = new CaptionTranslator();
  private readonly hover = new HoverTranslator();
  private sampleUrl = "";
  private sample = "";
  private readonly selection = new SelectionTranslator();
  private readonly bar = new SelectionBar(({ text, rect, sentence }) => this.selection.translateSelection(text, rect, sentence));
  private readonly bubble = new FloatingBubble({
    onTranslate: () => this.togglePage(),
    onToggleAuto: () => void this.toggleAuto(),
    onToggleDisplayMode: () => void this.toggleDisplayMode(),
    onDisable: () => void this.setBubbleEnabled(false),
  });
  private readonly auto = new AutoTranslator({
    batchSize: 80,
    prefetchScreens: 1,
    debounceMs: 400,
    onPass: (units) => this.translateUnits(units, "auto"),
  });

  private session: PageSession | NativePageSession | null = null;
  private sessionMode: SubmitMode = "manual";
  private busy = false;
  private autoActive = false;
  private autoPaused = false;
  private settingsRevision = 0;
  private resubmits = 0;
  /** A finite snapshot keeps manual translation linear even on infinite-scroll pages. */
  private remaining: ParaUnit[] = [];
  private waveOffset = 0;

  init(): Promise<void> {
    injectStyles();
    addStyles("selection-bar", SELECTION_BAR_CSS);
    this.selection.init();
    this.hover.init();
    document.addEventListener("keydown", inputUndoKey, true);
    this.bar.init();
    chrome.storage.onChanged.addListener(this.onSettingsChanged);
    window.addEventListener("pagehide", this.onPageHide, true);
    window.addEventListener("pageshow", this.onPageShow, true);
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    return this.loadAndApply();
  }

  private readonly onSettingsChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
    if (area === "local" && changes[SETTINGS_KEY]) void this.loadAndApply();
  };

  // On a bfcache freeze (event.persisted) the JS context survives, so we only stop
  // in-flight network work and keep all listeners/observers alive for restore.
  private readonly onPageHide = (event: PageTransitionEvent): void => {
    hideToast();
    this.stopSession();
    this.auto.disable();
    this.autoActive = false;
    this.hover.clear();
    this.selection.cancel();
    this.captions.stop();
    if (event.persisted) return;
    this.bar.destroy();
    this.selection.destroy();
    this.hover.destroy();
    document.removeEventListener("keydown", inputUndoKey, true);
    this.bubble.unmount();
    chrome.storage.onChanged.removeListener(this.onSettingsChanged);
    window.removeEventListener("pagehide", this.onPageHide, true);
    window.removeEventListener("pageshow", this.onPageShow, true);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
  };

  private readonly onPageShow = (event: PageTransitionEvent): void => {
    if (event.persisted) this.loadAndApply();
  };

  /**
   * Auto-translate is keyed off settings in SHARED storage, so a change made in
   * one tab reaches every other tab. Gating on visibility here is what stops a
   * background tab from translating itself the moment auto is switched on
   * somewhere else — it only starts once the user actually looks at it.
   */
  private readonly onVisibilityChange = (): void => {
    this.syncAuto();
    if (!isPageVisible() && this.sessionMode === "auto" && this.busy) this.stopSession();
  };

  private loadAndApply(): Promise<void> {
    const revision = ++this.settingsRevision;
    return loadSettings()
      .then(settings => { if (revision === this.settingsRevision) this.applySettings(settings); })
      .catch(() => undefined);
  }

  private applySettings(settings: Settings): void {
    const prev = this.settings;
    const auto = isAutoOnFor(settings, location.hostname);
    if (auto !== this.autoWanted()) {
      this.autoPaused = false;
      if (!auto && this.sessionMode === "auto") this.stopSession();
    }
    // Keep a page in one language, from one service and one privacy policy.
    // Cosmetic changes, including display mode, reuse existing translations.
    if (prev && (prev.engine !== settings.engine || prev.targetLang !== settings.targetLang ||
        prev.endpoint !== settings.endpoint || prev.model !== settings.model || prev.protocol !== settings.protocol ||
        prev.glossary !== settings.glossary || prev.maskSensitive !== settings.maskSensitive ||
        prev.consistentTerms !== settings.consistentTerms || prev.sourceSkip !== settings.sourceSkip ||
        prev.translateUiText !== settings.translateUiText)) {
      this.auto.disable();
      this.autoActive = false;
      this.stopSession();
      this.renderer.restoreAll();
      this.selection.cancel();
      this.captions.stop();
      this.hover.clear();
      this.sample = "";
    }
    this.settings = settings;
    this.hover.key = settings.hoverKey;
    this.bar.setMode(selectionModeFor(settings, location.href));
    applyTheme(settings.translationColor);
    setTranslateUiText(settings.translateUiText);
    this.renderer.setTargetLang(settings.targetLang);
    this.selection.setTargetLang(settings.targetLang);
    this.renderer.setDisplayMode(settings.displayMode);
    this.bubble.setDisplayMode(settings.displayMode);
    this.auto.update({
      batchSize: settings.autoTranslateBatchSize,
      prefetchScreens: settings.autoTranslatePrefetchScreens,
      debounceMs: settings.autoTranslateDebounceMs,
    });

    if (isTopFrame() && settings.floatingBubbleEnabled) this.bubble.mount();
    else this.bubble.unmount();

    this.syncAuto();
  }

  /** Auto-translate setting for THIS host (per-site rule beats the global default). */
  private autoWanted(): boolean {
    return this.settings ? isAutoOnFor(this.settings, location.hostname) : false;
  }

  private syncAuto(): void {
    const enabled = this.autoWanted() && !this.autoPaused;
    this.bubble.setAutoEnabled(enabled);
    const active = enabled && isPageVisible();
    if (active && !this.autoActive) {
      this.autoActive = true;
      this.auto.enable();
    } else if (!active && this.autoActive) {
      this.autoActive = false;
      this.auto.disable();
    }
  }

  async handleCommand(command: ContentCommand): Promise<Partial<PageStatus>> {
    switch (command) {
      case "SHOW_SELECTION_TOOLBAR": {
        // A popup can save a site rule immediately before opening the toolbar.
        const mode = selectionModeFor(await loadSettings(), location.href);
        this.bar.setMode(mode);
        if (mode === "off") throw new Error(this.text("selectionToolbarDisabled"));
        if (!this.bar.openManually()) throw new Error(this.text("toastNoText"));
        return {};
      }
      case "TOGGLE_PAGE":
        this.togglePage();
        return {};
      case "TRANSLATE_PAGE":
        this.translatePage();
        return {};
      case "TRANSLATE_SELECTION":
        if (!this.selection.translateCurrentSelection()) showToast(this.text("toastNoText"), "info", 2200);
        return {};
      case "RESUME_AUTO":
        this.autoPaused = false;
        this.syncAuto();
        return {};
      case "RETRY_FAILED":
        if (this.busy || !this.settings) return {};
        this.waveOffset = 0;
        this.remaining = this.renderer.takeFailed();
        this.continueSweep("manual");
        return {};
      case "RESTORE_ORIGINAL":
        this.restoreOriginal();
        return {};
      case "STOP_TRANSLATION":
        this.pauseAuto();
        this.stopSession();
        showToast(this.text(this.autoPaused ? "toastPaused" : "toastStopped"), "info", 2500);
        return {};
      case "TOGGLE_AUTO":
        void this.toggleAuto();
        return {};
      case "TOGGLE_DISPLAY_MODE":
        void this.toggleDisplayMode();
        return {};
      case "TOGGLE_CAPTIONS":
        return { captions: this.captions.toggle() };
      case "TRANSLATE_INPUT":
        void translateFocusedInput();
        return {};
      case "UNDO_INPUT":
        undoInput();
        return {};
      case "GET_STATUS":
        return {
          active: this.renderer.size > 0,
          translated: this.renderer.appliedCount,
          failed: this.renderer.failedCount,
          pending: this.pending(),
          autoPaused: this.autoPaused,
          busy: this.busy,
          captions: this.captions.active,
          auto: this.autoWanted(),
          displayMode: this.settings?.displayMode ?? "bilingual",
        };
      default:
        return {};
    }
  }

  private togglePage(): void {
    if (this.renderer.size > 0) this.restoreOriginal();
    else this.translatePage();
  }

  private translatePage(): void {
    const settings = this.settings;
    if (!settings) return;
    if (this.renderer.size > 0) this.restoreOriginal({ silent: true });
    this.autoPaused = false;
    this.syncAuto();
    this.hover.clear();
    this.sample = "";
    this.waveOffset = 0;
    this.remaining = collectPrioritized({
      accept: unit => !settings.sourceSkip || !shouldSkipTranslation(unit.text, settings.targetLang),
    });
    if (!this.continueSweep("manual")) showToast(this.text("toastNoText"), "info", 2600);
  }

  private continueSweep(mode: "manual" | "sweep" = "sweep"): boolean {
    if (!this.settings) return false;
    while (this.waveOffset < this.remaining.length) {
      const start = this.waveOffset;
      this.waveOffset += this.settings.maxSegments;
      const units = this.remaining.slice(start, this.waveOffset);
      if (this.translateUnits(units, mode)) return true;
    }
    this.remaining = [];
    return false;
  }

  private translateUnits(units: ParaUnit[], mode: SubmitMode): boolean {
    if (!this.settings) return false;
    const settings = this.settings;

    const fresh: ParaUnit[] = [];
    for (const unit of units) {
      if (!unit.block.isConnected || unit.block.dataset.lens) continue;
      if (mode === "sweep" && (unit.nodes.some(node => !unit.block.contains(node) || shouldSkipElement(node.parentElement)) ||
          paragraphText(unit.nodes) !== unit.text)) continue;
      if (mode === "auto" && settings.sourceSkip && shouldSkipTranslation(unit.text, settings.targetLang)) continue;
      fresh.push(unit);
    }
    if (!fresh.length) return false;

    const segments: Segment[] = fresh.map((unit) => {
      const id = createId("seg");
      this.renderer.register(id, unit);
      return { id, text: unit.text };
    });

    this.submit(segments, mode);
    return true;
  }

  /**
   * Hand segments to the background. If a run is already in flight they are
   * APPENDED to it, so newly scrolled paragraphs join the same pool of parallel
   * requests instead of queueing behind the whole previous batch.
   */
  private submit(segments: Segment[], mode: SubmitMode): void {
    try {
      ensureExtensionContext();
    } catch (error) {
      this.remaining = [];
      this.renderer.dropUnresolved();
      showToast(formatContentError(error), "error", 5000);
      return;
    }

    if (this.session?.active && this.session.append(segments)) {
      // A user action joining a scroll-driven run takes ownership of it —
      // otherwise its completion toast and page sweep would be suppressed.
      if (isUserInitiated(mode) && !isUserInitiated(this.sessionMode)) this.sessionMode = mode;
      if (mode === "manual") showToast(this.text("toastSubmitted", [String(segments.length)]), "info", 2600);
      return;
    }

    // An append can lose a race with a closing worker port. Take ownership
    // of every outstanding item before starting its replacement.
    if (this.session?.active) {
      this.session.cancel();
      segments = this.renderer.unresolvedSegments();
    }
    this.sessionMode = mode;
    const settings = this.settings!;
    if (this.sampleUrl !== location.href) { this.sampleUrl = location.href; this.sample = ""; }
    if (settings.consistentTerms && this.sample.length < 1600) {
      this.sample = [this.sample, ...segments.map(segment => segment.text)].filter(Boolean).join("\n").slice(0, 5500);
    }
    const Session = settings.engine === "model" ? PageSession : NativePageSession;
    this.session = new Session(this.renderer, segments, {
      onBusy: (busy) => {
        this.busy = busy;
        this.bubble.setBusy(busy);
      },
      onProgress: p => {
        const total = this.renderer.size + this.queued();
        this.bubble.setProgress(Math.max(0, this.renderer.size - p.total) + p.completed + p.failed, total);
      },
      onRetry: (msg) => {
        if (isUserInitiated(this.sessionMode)) showToast(msg, "warning", 4000);
      },
      onComplete: (result) => {
        if (this.resubmitUnresolved()) return;
        if (this.continueSweep()) return; // more of the page still to translate
        if (isUserInitiated(this.sessionMode)) {
          const tone = this.renderer.failedCount ? "warning" : "success";
          showToast(this.text("toastComplete", [String(this.renderer.appliedCount), String(this.renderer.size)]), tone, 3500);
        } else if (result.failed) {
          showToast(this.text("toastComplete", [String(result.completed), String(result.total)]), "warning", 3000);
        } else {
          hideToast();
        }
        if (this.autoActive) this.auto.nudge();
      },
      onCancelled: () => {
        this.remaining = [];
        this.renderer.dropUnresolved();
        if (isUserInitiated(this.sessionMode)) showToast(this.text("toastStopped"), "info", 2500);
      },
      onDropped: () => {
        // The service worker went away mid-run; retry the leftovers once or twice
        // instead of leaving placeholders shimmering forever.
        if (!this.resubmitUnresolved()) {
          this.renderer.dropUnresolved();
          this.remaining = [];
        }
      },
      onFatal: (msg) => {
        this.remaining = [];
        this.renderer.dropUnresolved();
        showToast(msg, "error", 6000);
      },
    }, { targetLang: settings.targetLang, sample: settings.consistentTerms ? this.sample : "" });

    if (mode === "manual") {
      showToast(this.text("toastSubmitted", [String(segments.length)]), "info", 3000);
    }
    try {
      this.session.start();
    } catch (error) {
      this.session.cancel();
      this.remaining = [];
      this.busy = false;
      this.bubble.setBusy(false);
      this.renderer.dropUnresolved();
      showToast(formatContentError(error), "error", 5000);
    }
  }

  /** Re-open a session for anything the last one never answered. */
  private resubmitUnresolved(): boolean {
    const leftovers = this.renderer.unresolvedSegments();
    if (!leftovers.length) {
      this.resubmits = 0;
      return false;
    }
    if (this.resubmits >= MAX_RESUBMITS) {
      this.resubmits = 0;
      this.renderer.dropUnresolved();
      return false;
    }
    this.resubmits += 1;
    this.session = null;
    this.submit(leftovers, this.sessionMode);
    return true;
  }

  private queued(): number {
    return Math.max(0, this.remaining.length - this.waveOffset);
  }

  private pending(): number {
    return this.renderer.size - this.renderer.appliedCount - this.renderer.failedCount + this.queued();
  }

  private pauseAuto(): void {
    this.autoPaused = this.autoWanted();
    this.syncAuto();
  }

  private restoreOriginal(options: { silent?: boolean } = {}): void {
    this.pauseAuto();
    this.stopSession();
    this.hover.clear();
    this.renderer.restoreAll();
    if (!options.silent) showToast(this.text(this.autoPaused ? "toastRestoredPaused" : "toastRestored"), "success", 3000);
  }

  private stopSession(): void {
    this.session?.cancel();
    this.session = null;
    this.resubmits = 0;
    this.remaining = [];
    this.busy = false;
    this.bubble.setBusy(false);
    // We disconnect before the worker's SESSION_CANCELLED can arrive, so nothing
    // else would ever clear the placeholders of the paragraphs still in flight.
    this.renderer.dropUnresolved();
  }

  /**
   * Scope the switch to the site being viewed by writing a per-site rule. The
   * old behaviour flipped a single global flag, which meant turning auto on for
   * one site turned it on everywhere — and a site rule could leave the switch
   * unable to turn auto off at all.
   */
  private async toggleAuto(): Promise<void> {
    if (this.autoPaused) {
      this.autoPaused = false;
      this.syncAuto();
      showToast(this.text("autoOnHost", [location.hostname]), "success", 2600);
      return;
    }
    const settings = await loadSettings().catch(() => this.settings);
    if (!settings) return;
    const host = location.hostname;
    const next = !isAutoOnFor(settings, host);
    const updated = normalizeSettings({ ...settings, siteRules: setAutoForHost(settings, host, next) });
    await saveSettings(updated).catch(() => undefined);
    this.applySettings(updated);
    showToast(
      this.text(next ? "autoOnHost" : "autoOffHost", [host]),
      next ? "success" : "info",
      2600,
    );
  }

  private async toggleDisplayMode(): Promise<void> {
    const settings = await loadSettings().catch(() => this.settings);
    if (!settings) return;
    const next = settings.displayMode === "bilingual" ? "replace" : "bilingual";
    const updated = normalizeSettings({ ...settings, displayMode: next });
    await saveSettings(updated).catch(() => undefined);
    this.applySettings(updated);
    showToast(this.text(next === "bilingual" ? "displayBilingual" : "displayReplace"), "success", 2000);
  }

  private async setBubbleEnabled(enabled: boolean): Promise<void> {
    const settings = await loadSettings().catch(() => this.settings);
    if (!settings) return;
    await saveSettings(normalizeSettings({ ...settings, floatingBubbleEnabled: enabled })).catch(() => undefined);
  }

  private text(key: string, subs?: string[]): string {
    return chrome.i18n.getMessage(key, subs) || key;
  }
}
