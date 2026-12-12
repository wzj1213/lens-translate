import type { ThemeMode } from "./types";

/** Extension pages only. Web pages keep their own theme and root attributes. */
export function applyDocTheme(theme: ThemeMode): void {
  const root = document.documentElement;
  if (theme === "light" || theme === "dark") root.setAttribute("data-theme", theme);
  else root.removeAttribute("data-theme");
}
