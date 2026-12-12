export function isYouTubeHost(host: string): boolean {
  return /^(?:www\.|m\.)?youtube\.com$/.test(host);
}

export function isYouTubeVideo(url: URL): boolean {
  return isYouTubeHost(url.hostname) && (url.pathname === "/watch" || url.pathname.startsWith("/shorts/"));
}
