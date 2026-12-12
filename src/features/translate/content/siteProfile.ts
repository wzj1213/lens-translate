import { isYouTubeHost } from "@shared/video";
import profiles from "./siteProfiles.json";

export function profileFor(url: URL) {
  return profiles.find(rule => rule.host === url.hostname && new RegExp(rule.path).test(url.pathname));
}

let playerPage = false;
let lastUrl = "";
let active: ReturnType<typeof profileFor>;
export function inReadingArea(element: Element): boolean {
  if (location.href !== lastUrl) {
    lastUrl = location.href;
    const url = new URL(lastUrl);
    active = profileFor(url);
    playerPage = isYouTubeHost(url.hostname);
  }
  // The player owns its controls and rapidly changing captions. Only the
  // opt-in subtitle session should translate these, even with site auto on.
  if (playerPage && element.closest(".html5-video-player, .ytp-caption-segment, .ytp-caption-window-container")) return false;
  return !active || (!element.closest(active.exclude) && Boolean(element.closest(active.include)));
}
