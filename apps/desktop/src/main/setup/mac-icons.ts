import { globalShortcut } from "electron";
import type { LiveMacIcons } from "@nestor/contracts";
import { showWindow } from "./background-window";
import { keepOutOfDock } from "./dock-presence";
import { getRegisteredMainWindow } from "./finished-work-notifier-instance";

export const REOPEN = "Command+Option+Shift+N";
let registered = false;
let reservedByCall = false;
let trayAvailable = false;
let current: LiveMacIcons | undefined;

export const macIcons = () => current;

/** A custom call shortcut can take the key before Electron sees it. */
export function reserveReopenForCall(reserved: boolean) {
  if (reservedByCall === reserved) return;
  reservedByCall = reserved;
  if (current) return applyMacIcons(current, trayAvailable);
}

// Reserve a way back only while both icons are off. A local Electron build
// may not be indexed by Spotlight. Never unregister another action's keys.
function recoveryKey(needed: boolean) {
  if (needed === registered) return;
  if (!needed) {
    globalShortcut.unregister(REOPEN);
    registered = false;
    return;
  }
  try {
    registered =
      !globalShortcut.isRegistered(REOPEN) &&
      globalShortcut.register(REOPEN, () =>
        showWindow(getRegisteredMainWindow()),
      );
  } catch {
    registered = false;
  }
}

export function applyMacIcons(
  saved: Pick<LiveMacIcons, "showInMenuBar" | "showInDock">,
  hasTray: boolean,
) {
  trayAvailable = hasTray;
  const needsKey = !hasTray && !saved.showInDock;
  recoveryKey(needsKey && !reservedByCall);
  const shortcutUnavailable = needsKey && !registered;
  if (
    current &&
    current.showInMenuBar === saved.showInMenuBar &&
    current.showInDock === saved.showInDock &&
    current.shortcutUnavailable === shortcutUnavailable
  )
    return;
  current = { ...saved, shortcutUnavailable };
  const window = getRegisteredMainWindow();
  const hidden = !saved.showInDock && !shortcutUnavailable;
  // Changing activation policy in a full-screen Space can strand the window.
  if (hidden && window?.isFullScreen()) {
    const choice = current;
    window.once("leave-full-screen", () => {
      if (choice === current) keepOutOfDock("dock setting", true);
    });
    window.setFullScreen(false);
  } else keepOutOfDock("dock setting", hidden);
  return current;
}
