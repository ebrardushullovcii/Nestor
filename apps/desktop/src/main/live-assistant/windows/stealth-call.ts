import { app, BrowserWindow } from "electron";
import { letKeyboardGo } from "../../setup/background-window";
import { keepOutOfDock, stepBack } from "../../setup/dock-presence";
import { getRegisteredMainWindow } from "../../setup/finished-work-notifier-instance";
import type { HostParts } from "../follow-core";

let on = false;
/** Leaving full screen now: its end settles stealth as it is then. */
let leaving = false;
/** Enough for the app in front to be on top again. */
const BEHIND_MS = 300;

/**
 * Turned on by a click in the popup, or while the person types there, it has the
 * keyboard. In stealth the app behind gets it; Nestor's main window keeps it.
 */
function leavePopup() {
  if (process.platform === "darwin") {
    // A Mac doesn't give it back the first time Nestor leaves the Dock.
    const window = macWindow();
    if (window && app.isActive() && !window.isFocused()) stepBack();
    return;
  }
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && focused !== getRegisteredMainWindow()) letKeyboardGo();
}

/** A Mac's main window, the only one that can go full screen. */
function macWindow(): BrowserWindow | null {
  const window = getRegisteredMainWindow();
  if (process.platform !== "darwin" || !window || window.isDestroyed())
    return null;
  return window;
}

/**
 * A call in stealth: Nestor is out of a Mac's Dock, and its main window can't
 * go full screen there: Hide everything can't hide it then, as that leaves an
 * empty black screen. One already full screen leaves it first: leaving the Dock
 * before that removes its Space at once, and the window then sticks at full
 * size around the meeting and keeps Nestor from quitting. If everything
 * else is hidden, it is hidden then too.
 */
export function stealthCall(
  next: boolean,
  { broadcast, popup }: Pick<HostParts, "broadcast" | "popup">,
) {
  if (next === on) return;
  on = next;
  const window = macWindow();
  if (!next) {
    keepOutOfDock("stealth call", false);
    window?.setFullScreenable(true);
    return;
  }
  const settle = () => {
    // Stealth may have ended while it left full screen.
    if (!on) return;
    if (window && !window.isDestroyed()) window.setFullScreenable(false);
    keepOutOfDock("stealth call", true);
    leavePopup();
  };
  if (leaving) return;
  if (!window?.isFullScreen()) return settle();
  leaving = true;
  // Leaving full screen, a Mac puts it over the meeting for a moment before
  // the app in front is on top again: unseen and untouched until then.
  const opacity = window.getOpacity();
  window.setIgnoreMouseEvents(true);
  window.setOpacity(0);
  window.once("leave-full-screen", () => {
    leaving = false;
    settle();
    if (popup.hidden()) broadcast.hideMain(true, true);
    setTimeout(() => {
      if (window.isDestroyed()) return;
      window.setOpacity(opacity);
      window.setIgnoreMouseEvents(false);
    }, BEHIND_MS);
  });
  window.setFullScreen(false);
}
