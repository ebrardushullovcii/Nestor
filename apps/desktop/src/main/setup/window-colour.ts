import { type BrowserWindow, nativeTheme } from "electron";
import type { AppearanceTheme } from "@nestor/contracts";

/** `--background` in globals.css, so the window and its page look the same. */
const PAGE = { dark: "#151413", light: "#f2f0ec" };
const chosen = new WeakMap<BrowserWindow, AppearanceTheme>();

/**
 * The colour of the window itself. macOS shows it wherever the page isn't
 * painted yet: at start, and while the window grows to the full screen.
 */
export function windowColour(theme: AppearanceTheme = "system"): string {
  if (process.platform !== "darwin") return "#0e1726";
  const dark =
    theme === "system" ? nativeTheme.shouldUseDarkColors : theme === "dark";
  return dark ? PAGE.dark : PAGE.light;
}

export const windowTheme = (window: BrowserWindow) => chosen.get(window);

export function setWindowTheme(window: BrowserWindow, theme: AppearanceTheme) {
  chosen.set(window, theme);
  if (process.platform === "darwin")
    window.setBackgroundColor(windowColour(theme));
}

/** Follows the chosen theme, and the computer's own while that is the choice. */
export function bindWindowColour(
  window: BrowserWindow,
  theme: AppearanceTheme = "system",
) {
  const follow = () => setWindowTheme(window, chosen.get(window) ?? theme);
  follow();
  nativeTheme.on("updated", follow);
  window.once("closed", () => nativeTheme.off("updated", follow));
}
