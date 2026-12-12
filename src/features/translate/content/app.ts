import { SelectionBar, SELECTION_BAR_CSS } from "@content/selection-bar";
import { contextPrefix } from "@shared/privacy";
import { getPageSettings } from "@shared/pageClient";
import { shouldSkipTranslation } from "@shared/langDetect";
import type { ContentCommand, PageSettings, PageStatus, Segment } from "@shared/types";
import { createId } from "@shared/util";
import { collectPrioritized } from "@features/translate/content/collect";
import { ensureExtensionContext, formatContentError, isTopFrame } from "@content/env";
import { FloatingBubble } from "@features/translate/content/bubble";
import { CaptionTranslator } from "./captions";
import { HoverTranslator } from "./hover";
import { cancelDrafts, inputUndoKey, undoInput, translateFocusedInput } from "@features/translate/content/inputBox";
import { isVisible, languageHint, paragraphText, resetScanCaches, setTranslateUiText, shouldSkipElement, type ParaUnit } from "@features/translate/content/paragraphGrouper";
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

// Ordinary fragment links scroll inside the same article. Hash routers navigate.
function route(): string {
  const { pathname, hash } = location;
  return pathname + (/^#!?\//.test(hash) ? hash : "");
}

export class TranslatorApp {
  private settings: PageSettings | null = null;
  private readonly renderer = new Renderer(block => this.auto.refresh(block), active => this.bubble.setActive(active));
  private readonly captions = new CaptionTranslator();
  private readonly hover = new HoverTranslator();
  private readonly navigation = (window as Window & { navigation?: EventTarget }).navigation;
  private currentRoute = route();
  private query = location.search;
  private navigationFrame = 0;
  private sample = "";
  private readonly selection = new SelectionTranslator();
  private readonly bar = new SelectionBar(({ text, rect, sentence }) => this.selection.translateSelection(text, rect, sentence));
  private readonly bubble = new FloatingBubble({
    onTranslate: () => this.togglePage(),
    onToggleAuto: () => void this.toggleAuto(),
    onToggleDisplayMode: () => void this.toggleDisplayMode(),
    onDisable: () => void this.changePreference("hide-bubble"),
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
  private interrupted: ParaUnit[] = [];

  init(): Promise<void> {
    injectStyles();
    addStyles("selection-bar", SELECTION_BAR_CSS);
    this.selection.init();
    this.hover.init();
    document.addEventListener("keydown", inputUndoKey, true);
    this.bar.init();
    window.addEventListener("pagehide", this.onPageHide, true);
    window.addEventListener("pageshow", this.onPageShow, true);
    this.navigation?.addEventListener("currententrychange", this.onEntryChange);
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    return this.loadAndApply();
  }

  // On a bfcache freeze (event.persisted) the JS context survives, so we only stop
  // in-flight network work and keep all listeners/observers alive for restore.
  private readonly onPageHide = (event: PageTransitionEvent): void => {
    cancelAnimationFrame(this.navigationFrame);
    this.navigationFrame = 0;
    hideToast();
    this.stopSession();
    cancelDrafts();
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
    window.removeEventListener("pagehide", this.onPageHide, true);
    window.removeEventListener("pageshow", this.onPageShow, true);
    this.navigation?.removeEventListener("currententrychange", this.onEntryChange);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
  };

  private readonly onPageShow = (event: PageTransitionEvent): void => {
    if (event.persisted) this.loadAndApply();
  };

  private readonly onEntryChange = (event: Event): void => {
    const next = route();
    const searchChanged = this.query !== location.search;
    this.query = location.search;
    // Sites often replace tracking parameters or playback time without navigating.
    if (this.currentRoute === next &&
        (!searchChanged || (event as Event & { navigationType?: string }).navigationType === "replace")) return;
    this.currentRoute = next;
    this.sample = "";
    this.auto.disable();
    this.autoActive = false;
    this.stopSession();
    this.renderer.restoreAll();
    cancelDrafts();
    this.hover.clear();
    this.selection.cancel();
    this.bar.hide();
    hideToast();
    // Re-observe the new article after the router has updated the document.
    cancelAnimationFrame(this.navigationFrame);
    this.navigationFrame = requestAnimationFrame(() => {
      this.navigationFrame = 0;
      this.syncAuto();
    });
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
    return getPageSettings()
      .then(settings => { if (revision === this.settingsRevision) this.applySettings(settings); })
      .catch(() => undefined);
  }

  private applySettings(settings: PageSettings): void {
    const prev = this.settings;
    if (prev && prev.writingLang !== settings.writingLang) cancelDrafts();
    const auto = settings.auto;
    if (auto !== this.autoWanted()) {
      this.autoPaused = false;
      if (!auto && this.sessionMode === "auto") this.stopSession();
    }
    // Keep a page in one language, from one service and one privacy policy.
    // Cosmetic changes, including display mode, reuse existing translations.
    if (prev && (prev.engine !== settings.engine || prev.targetLang !== settings.targetLang ||
        prev.serviceId !== settings.serviceId || prev.model !== settings.model ||
        prev.consistentTerms !== settings.consistentTerms || prev.sourceSkip !== settings.sourceSkip ||
        prev.translateUiText !== settings.translateUiText)) {
      this.auto.disable();
      this.autoActive = false;
      this.stopSession();
      this.renderer.restoreAll();
      cancelDrafts();
      this.selection.cancel();
      this.captions.stop();
      this.hover.clear();
      this.sample = "";
    }
    this.settings = settings;
    if (this.hover.key !== settings.hoverKey) this.hover.clear();
    this.hover.key = settings.hoverKey;
    this.hover.setTargetLang(settings.targetLang);
    this.bar.setMode(settings.selectionMode);
    applyTheme(settings.translationColor, settings.theme);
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
    return this.settings?.auto ?? false;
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
      case "REFRESH_SETTINGS":
        await this.loadAndApply();
        return {};
      case "SHOW_SELECTION_TOOLBAR": {
        // A popup can save a site rule immediately before opening the toolbar.
        const mode = (await getPageSettings()).selectionMode;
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
        this.remaining = [...this.renderer.takeFailed(), ...this.interrupted];
        this.interrupted = [];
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
        return { captions: this.captions.toggle(this.settings?.sourceSkip ? this.settings.targetLang : "") };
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
          failed: this.renderer.failedCount + this.interrupted.length,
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
      accept: unit => !settings.sourceSkip || !shouldSkipTranslation(unit.text, settings.targetLang, languageHint(unit.block)),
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

    if (mode !== "auto") resetScanCaches();
    const fresh: ParaUnit[] = [];
    for (const unit of units) {
      if (!unit.block.isConnected || unit.block.dataset.lens) continue;
      if (mode !== "auto" && (unit.nodes.some(node => !unit.block.contains(node) || !node.parentElement ||
          shouldSkipElement(node.parentElement) || !isVisible(node.parentElement)) ||
          paragraphText(unit.nodes) !== unit.text)) continue;
      if (mode === "auto" && settings.sourceSkip && shouldSkipTranslation(unit.text, settings.targetLang, languageHint(unit.block))) continue;
      fresh.push(unit);
    }
    if (!fresh.length) return false;
    injectStyles();

    const segments: Segment[] = fresh.map((unit) => {
      const id = createId("seg");
      this.renderer.register(id, unit);
      return { id, text: unit.text, sourceHint: settings.engine === "chrome" ? languageHint(unit.block) : undefined };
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
    if (settings.engine === "model" && settings.consistentTerms && this.sample.length < 1600) {
      // Build a bounded excerpt without copying a full wave of long paragraphs.
      for (const segment of segments) {
        const room = 5500 - this.sample.length - (this.sample ? 1 : 0);
        if (room <= 0) break;
        const text = contextPrefix(segment.text, room);
        if (text) this.sample += (this.sample ? "\n" : "") + text;
        if (segment.text.length >= room) break;
      }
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
        if (result.message && (!isUserInitiated(this.sessionMode) || !this.renderer.appliedCount)) {
          showToast(result.message, "warning", 6000);
        } else if (isUserInitiated(this.sessionMode)) {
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
      onFatal: (msg, retryPending) => {
        if (this.autoActive) this.pauseAuto();
        if (retryPending) {
          // Keep successful rows. Only the current wave has DOM placeholders.
          for (const { id } of this.renderer.unresolvedSegments()) this.renderer.markError(id, msg);
          this.interrupted = this.remaining.slice(this.waveOffset);
        }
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
    this.interrupted = [];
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
    await this.changePreference("toggle-auto");
  }

  private async toggleDisplayMode(): Promise<void> {
    await this.changePreference("toggle-display");
  }

  private async changePreference(action: "toggle-auto" | "toggle-display" | "hide-bubble"): Promise<void> {
    try {
      const settings = await getPageSettings(action);
      this.settingsRevision++;
      this.applySettings(settings);
      if (action === "toggle-auto") {
        showToast(this.text(settings.auto ? "autoOnHost" : "autoOffHost", [location.hostname]),
          settings.auto ? "success" : "info", 2600);
      } else if (action === "toggle-display") {
        showToast(this.text(settings.displayMode === "bilingual" ? "displayBilingual" : "displayReplace"), "success", 2000);
      }
    } catch (error) { showToast(formatContentError(error), "error", 4000); }
  }

  private text(key: string, subs?: string[]): string {
    return chrome.i18n.getMessage(key, subs) || key;
  }
}
