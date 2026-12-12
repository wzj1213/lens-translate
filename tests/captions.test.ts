// @vitest-environment-options {"url":"https://www.youtube.com/watch?v=example"}
import { afterEach, expect, it, vi } from "vitest";
import { activeVideo, CaptionTranslator, upcoming } from "@features/translate/content/captions";
import { translateText } from "@shared/translateText";

vi.mock("@shared/translateText", () => ({ translateText: vi.fn() }));
vi.mock("@content/toast", () => ({ showToast: vi.fn() }));

const player = new CaptionTranslator();
afterEach(() => { player.stop(); vi.useRealTimers(); vi.resetAllMocks(); document.body.replaceChildren(); });

function setup(tracks: TextTrack[] = []) {
  document.body.innerHTML = "<div class='html5-video-player'><video></video><span class='ytp-caption-segment'></span></div>";
  const list = Object.assign(new EventTarget(), tracks, { length: tracks.length });
  const video = document.querySelector("video")!;
  Object.defineProperty(video, "textTracks", { value: list });
  return { video, caption: document.querySelector(".ytp-caption-segment")!, overlay: () => document.querySelector<HTMLElement>(".lens-captions")! };
}

it("discards late translations across a seek and waits for the displayed line to change", async () => {
  const { video, caption, overlay } = setup();
  let stale!: (result: string) => void;
  vi.mocked(translateText).mockImplementationOnce(() => new Promise(resolve => { stale = resolve; })).mockResolvedValue("second translation");
  caption.textContent = "first"; player.toggle();
  video.dispatchEvent(new Event("seeking")); video.dispatchEvent(new Event("seeked"));
  stale("stale translation");
  await Promise.resolve();
  expect(overlay().hidden).toBe(true);
  expect(translateText).toHaveBeenCalledTimes(1);
  caption.textContent = "second";
  await vi.waitFor(() => expect(overlay().textContent).toBe("second translation"));
  player.stop();
  expect(overlay()).toBeNull();
});

it("uses timed cues when no DOM captions exist and restores the original track mode", async () => {
  const cue = {
    startTime: 0, endTime: 3,
    getCueAsHTML: () => { const node = document.createDocumentFragment(); node.append("original"); return node; },
  };
  const track = Object.assign(new EventTarget(), { mode: "disabled", kind: "subtitles", language: "en", cues: [cue], activeCues: [cue] });
  const { overlay } = setup([track as unknown as TextTrack]);
  vi.mocked(translateText).mockResolvedValue("translation");
  player.toggle();
  await vi.waitFor(() => expect(overlay().textContent).toBe("original\ntranslation"));
  expect(track.mode).toBe("hidden");
  player.stop();
  expect(track.mode).toBe("disabled");
});

it("selects the active Short rather than the first mounted video", () => {
  document.body.innerHTML = "<video></video><ytd-reel-video-renderer is-active><video id='active'></video></ytd-reel-video-renderer>";
  expect(activeVideo()?.id).toBe("active");
});

it("does not translate a hidden track over the displayed DOM caption", async () => {
  const cue = { startTime: 0, endTime: 3, text: "other language" };
  const track = Object.assign(new EventTarget(), { mode: "hidden", kind: "subtitles", language: "fr", cues: [cue], activeCues: [cue] });
  const { caption, overlay } = setup([track as unknown as TextTrack]);
  caption.textContent = "visible";
  vi.mocked(translateText).mockResolvedValue("translated");
  player.toggle();
  await vi.waitFor(() => expect(overlay().textContent).toBe("translated"));
  expect(translateText).toHaveBeenCalledExactlyOnceWith("visible", expect.objectContaining({ sourceHint: "" }));
});

it("recovers if seeking lands on the same text", async () => {
  vi.useFakeTimers();
  const { video, caption, overlay } = setup();
  caption.textContent = "refrain";
  vi.mocked(translateText).mockResolvedValue("chorus");
  player.toggle();
  await vi.advanceTimersByTimeAsync(10);
  video.dispatchEvent(new Event("seeking"));
  video.dispatchEvent(new Event("seeked"));
  expect(overlay().hidden).toBe(true);
  await vi.advanceTimersByTimeAsync(750);
  expect(overlay().textContent).toBe("chorus");
});

it("recovers on the next line without repeatedly charging for a failing cue", async () => {
  vi.useFakeTimers();
  const { video, caption, overlay } = setup();
  vi.mocked(translateText).mockRejectedValueOnce(new Error("temporary error")).mockResolvedValue("good");
  caption.textContent = "failed line";
  player.toggle();
  await vi.advanceTimersByTimeAsync(150);
  video.dispatchEvent(new Event("timeupdate"));
  await vi.advanceTimersByTimeAsync(500);
  expect(translateText).toHaveBeenCalledTimes(1);
  expect(player.active).toBe(true);
  caption.textContent = "next line";
  await vi.advanceTimersByTimeAsync(250);
  expect(overlay().textContent).toBe("good");
});

it("finds the next cue without copying a long cue list", () => {
  let reads = 0;
  const cues = new Proxy({ length: 40000 }, { get(target, key) {
    if (key === "length") return target.length;
    reads++;
    return { startTime: Number(key) * 2 };
  } }) as unknown as TextTrackCueList;
  expect(upcoming(cues, 5400)?.startTime).toBe(5402);
  expect(reads).toBeLessThan(20);
  expect(upcoming([{ startTime: 20 }] as unknown as TextTrackCueList, 10)).toBeUndefined();
});

it("skips target-language DOM captions and avoids duplicated original lines", async () => {
  const { caption, overlay } = setup();
  caption.textContent = "你喜欢读书吗？";
  player.toggle("简体中文");
  expect(translateText).not.toHaveBeenCalled();
  expect(overlay().hidden).toBe(true);
  vi.mocked(translateText).mockResolvedValue("Lens");
  caption.textContent = "Lens";
  await vi.waitFor(() => expect(translateText).toHaveBeenCalledTimes(1));
  expect(overlay().hidden).toBe(true);
});

it("keeps an already-translated hidden track readable without a model call", () => {
  const cue = { startTime: 0, endTime: 3, text: "可以看见这行字幕。" };
  const track = Object.assign(new EventTarget(), { mode: "hidden", kind: "subtitles", language: "zh", cues: [cue], activeCues: [cue] });
  const { overlay } = setup([track as unknown as TextTrack]);
  player.toggle("简体中文");
  expect(translateText).not.toHaveBeenCalled();
  expect(overlay().textContent).toBe(cue.text);
});

it.each([401, 402, 403, 404, 429])("stops sending cues after a blocking provider response (%i)", async status => {
  const { caption, overlay } = setup();
  vi.mocked(translateText).mockRejectedValueOnce(Object.assign(new Error("Service issue"), { status }));
  caption.textContent = "First line";
  player.toggle();
  await vi.waitFor(() => expect(player.active).toBe(false));
  expect(overlay()).toBeNull();
});
