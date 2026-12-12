import { isYouTubeVideo } from "@shared/video";
import { shouldSkipTranslation } from "@shared/langDetect";
import { t } from "@shared/i18n";
import { translateText } from "@shared/translateText";
import { showToast } from "@content/toast";

function videoId(): string {
  const url = new URL(location.href);
  return url.pathname === "/watch" ? url.searchParams.get("v") ?? "" : url.pathname;
}

/** Shorts can leave several full players mounted, including a paused predecessor. */
export function activeVideo(): HTMLVideoElement | null {
  let selected: HTMLVideoElement | null = null;
  let best = -1;
  for (const video of document.querySelectorAll("video")) {
    if (video.closest('[hidden],[aria-hidden="true"]')) continue;
    const rect = video.getBoundingClientRect();
    const width = Math.max(0, Math.min(innerWidth, rect.right) - Math.max(0, rect.left));
    const height = Math.max(0, Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top));
    const score = width * height + (video.paused ? 0 : innerWidth * innerHeight) +
      (video.closest("ytd-reel-video-renderer[is-active]") ? 2 * innerWidth * innerHeight : 0) +
      (video.closest(".html5-video-player") ? 1 : 0);
    if (score > best) { selected = video; best = score; }
  }
  return selected;
}

function cueText(cue: TextTrackCue): string {
  const vtt = cue as VTTCue;
  if (typeof vtt.getCueAsHTML === "function") return (vtt.getCueAsHTML().textContent ?? "").trim();
  return (vtt.text ?? "").trim();
}

/** TextTrackCueList is ordered. Avoid copying an entire film's cues per frame. */
export function upcoming(cues: TextTrackCueList, time: number): TextTrackCue | undefined {
  let lo = 0, hi = cues.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].startTime <= time) lo = mid + 1;
    else hi = mid;
  }
  const cue = cues[lo];
  return cue && cue.startTime <= time + 8 ? cue : undefined;
}

function visibleCaption(player: HTMLElement): string {
  const pieces: string[] = [];
  for (const span of player.querySelectorAll<HTMLElement>(".ytp-caption-segment")) {
    if (span.closest('[hidden],[aria-hidden="true"]')) continue;
    if (span.checkVisibility && !span.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })) continue;
    const style = getComputedStyle(span);
    if (style.visibility === "hidden" || style.display === "none") continue;
    const value = span.textContent?.trim();
    if (value) pieces.push(value);
  }
  return pieces.join(" ");
}

export class CaptionTranslator {
  private stopPlayback?: () => void;
  private skipTarget = "";
  get active(): boolean { return Boolean(this.stopPlayback); }

  stop(): void {
    const cancel = this.stopPlayback;
    this.stopPlayback = undefined;
    cancel?.();
  }

  toggle(skipTarget = ""): boolean {
    if (this.active) { this.stop(); return false; }
    const video = activeVideo();
    if (!video || !isYouTubeVideo(new URL(location.href))) throw new Error(t("captionsVideoOnly"));
    this.skipTarget = skipTarget;
    this.attach(video);
    showToast(t("captionsOn"), "info", 3000);
    return true;
  }

  private attach(video: HTMLVideoElement): void {
    const player = video.closest<HTMLElement>(".html5-video-player") ?? video.parentElement!;
    const overlay = document.createElement("div");
    overlay.dataset.lensUi = "captions";
    overlay.setAttribute("translate", "no");
    overlay.dir = "auto";
    overlay.className = "lens-captions";
    overlay.hidden = true;
    player.append(overlay);

    const cache = new Map<string, string>();
    const pending = new Map<string, AbortController>();
    const page = videoId();
    let current = "", source = "", seeking = false, timer = 0;
    let activated: TextTrack | undefined, observedTrack: TextTrack | undefined;
    let previousCaption = "", ignoreUntil = 0;
    let failed = "", stalledPreview = "", lastWarning = 0, disposed = false;

    const paint = () => {
      const output = cache.get(current);
      const translated = output === current && !source ? "" : output;
      const text = translated ? (source && source !== translated ? source + "\n" : "") + translated : "";
      if (overlay.textContent !== text) overlay.textContent = text;
      overlay.hidden = !translated;
    };
    const abortPending = () => {
      for (const controller of pending.values()) controller.abort();
      pending.clear();
    };
    const remember = (text: string, output: string) => {
      if (cache.size >= 400) cache.delete(cache.keys().next().value!);
      cache.set(text, output);
      if (current === text) paint();
    };
    const request = (text: string, lang: string, preview = false) => {
      if (!text || cache.has(text) || pending.has(text) || failed === text || (preview && text === stalledPreview)) return;
      if (this.skipTarget && shouldSkipTranslation(text, this.skipTarget, lang)) {
        remember(text, text);
        return;
      }
      if (pending.size >= 2) {
        if (preview) return;
        const oldest = pending.keys().next().value!;
        pending.get(oldest)?.abort();
        pending.delete(oldest);
      }
      const controller = new AbortController();
      pending.set(text, controller);
      void translateText(text, { sourceHint: lang, signal: controller.signal }).then(output => {
        if (controller.signal.aborted || disposed) return;
        remember(text, output);
      }).catch(error => {
        if (controller.signal.aborted || disposed) return;
        const blocking = error?.name === "AbortError" || [401, 402, 403, 404, 405, 429].includes(error?.status) ||
          [t("nativePackFailed"), t("nativeUnavailable"), t("nativePairUnavailable"), t("toastNeedConfig")].includes(error?.message);
        if (blocking) this.stop();
        else if (current !== text) { stalledPreview = text; return; }
        // Do not repeatedly request a failing cue on every timeupdate.
        failed = text;
        if (!lastWarning || Date.now() - lastWarning >= 8000) {
          showToast(error?.message || t("toastFailed"), "error", 4500);
          lastWarning = Date.now();
        }
      }).finally(() => {
        if (pending.get(text) === controller) pending.delete(text);
      });
    };

    const refresh = () => {
      clearTimeout(timer);
      timer = 0;
      if (disposed) return;
      if (!video.isConnected || videoId() !== page || !isYouTubeVideo(new URL(location.href))) {
        this.stop();
        return;
      }
      if (seeking || video.seeking) return;
      if (!overlay.isConnected) player.append(overlay);
      const visible = visibleCaption(player);
      const tracks = Array.from(video.textTracks ?? []).filter(track => ["subtitles", "captions"].includes(track.kind));
      let track = tracks.find(item => item.mode === "showing") ?? tracks.find(item => item.mode === "hidden");
      if (!track && tracks.length && !visible) {
        track = tracks[0];
        track.mode = "hidden";
        activated = track;
      }
      if (track !== observedTrack) {
        observedTrack?.removeEventListener("cuechange", schedule);
        observedTrack = track;
        track?.addEventListener("cuechange", schedule);
        abortPending();
        cache.clear();
        failed = "";
      }
      if (visible !== previousCaption || Date.now() >= ignoreUntil) previousCaption = "";
      const dom = visible !== previousCaption ? visible : "";
      const cues = Array.from(track?.activeCues ?? [])
        .filter(cue => cue.startTime <= video.currentTime && video.currentTime < cue.endTime)
        .map(cueText).filter(Boolean).join(" ");
      // A hidden track may be in another language. Prefer the captions the
      // viewer actually sees and prefetch only from the matching source.
      const useTrack = Boolean(cues && (!dom || track?.mode === "showing"));
      const text = useTrack ? cues : dom;
      source = useTrack && track?.mode === "hidden" ? cues : "";
      if (text !== current) {
        failed = "";
        stalledPreview = "";
      }
      current = text;
      paint();
      request(text, useTrack ? track?.language ?? "" : "");
      if (useTrack && track?.cues && pending.size < 2) {
        const next = upcoming(track.cues, video.currentTime);
        if (next) request(cueText(next), track.language, true);
      }
    };
    const schedule = () => {
      if (!timer && !disposed) timer = window.setTimeout(refresh, 85);
    };
    const onSeek = () => {
      previousCaption = visibleCaption(player);
      ignoreUntil = Date.now() + 600;
      seeking = true;
      current = "";
      failed = "";
      paint();
      abortPending();
    };
    const onSeeked = () => {
      seeking = false;
      refresh();
      if (previousCaption && !current && !disposed) timer = window.setTimeout(refresh, 620);
    };
    const reset = () => {
      onSeek();
      cache.clear();
      seeking = false;
      schedule();
    };
    const observer = new MutationObserver(records => {
      if (records.some(record => !overlay.contains(record.target))) schedule();
    });
    observer.observe(player, { subtree: true, childList: true, characterData: true });
    const onNavigate = () => this.stop();
    const onPlaying = (event: Event) => {
      if (event.target === video || !(event.target instanceof HTMLVideoElement)) return;
      if (activeVideo() === event.target && videoId() === page) {
        this.stop();
        this.attach(event.target);
      }
    };
    const listeners = new AbortController();
    const { signal } = listeners;
    video.textTracks?.addEventListener("change", schedule, { signal });
    video.textTracks?.addEventListener("addtrack", schedule, { signal });
    video.textTracks?.addEventListener("removetrack", schedule, { signal });
    video.addEventListener("timeupdate", schedule, { signal });
    video.addEventListener("seeking", onSeek, { signal });
    video.addEventListener("seeked", onSeeked, { signal });
    video.addEventListener("emptied", reset, { signal });
    document.addEventListener("yt-navigate-start", onNavigate, { signal });
    document.addEventListener("playing", onPlaying, { capture: true, signal });
    this.stopPlayback = () => {
      disposed = true;
      listeners.abort();
      observer.disconnect();
      clearTimeout(timer);
      overlay.remove();
      observedTrack?.removeEventListener("cuechange", schedule);
      if (activated?.mode === "hidden") activated.mode = "disabled";
      abortPending();
    };
    refresh();
  }
}
