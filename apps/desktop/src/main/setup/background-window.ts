import { app, BaseWindow, BrowserWindow } from "electron";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  keepOutOfDock,
  onceBehind,
  outOfDock,
  stepBack,
} from "./dock-presence";
import { showAppNotification } from "./finished-work-notifier-instance";
import { resolveDesktopUserDataDirectory } from "./user-data-directory";

export function showWindow(window: BrowserWindow | null | undefined): void {
  if (!window || window.isDestroyed()) return;
  keepOutOfDock("hide everything", false);
  leavingDock.get(window)?.();
  if (window.isMinimized()) window.restore();
  keepFocusedControl(window);
  window.show();
  window.focus();
}

/**
 * A Mac's hidden window forgets which part of it had the focus. Shown again, it
 * takes the first thing on the page, such as the "Skip to the page" link. With
 * the page chosen before that, the control the person was in stays focused.
 */
export function keepFocusedControl(window: BrowserWindow) {
  // Asked of a window in view, this would make it the active one.
  if (process.platform === "darwin" && !window.isVisible())
    window.webContents.focus();
}

/**
 * When a window of Nestor goes, a Mac gives the keyboard to its next one, also
 * while another app is in front. What is typed then reaches neither that app
 * nor, for the popup, its chat box. So no other one can take it while `act` runs.
 */
function keepKeyboard(window: BaseWindow, act: () => void) {
  const others =
    process.platform === "darwin"
      ? BrowserWindow.getAllWindows().filter(
          (other) => other !== window && other.isFocusable(),
        )
      : [];
  for (const other of others) other.setFocusable(false);
  act();
  for (const other of others) other.setFocusable(true);
}

/** Closes one that never had the keyboard, and no other gets it for that. */
export const closeQuietly = (window: BrowserWindow) =>
  keepKeyboard(window, () => window.destroy());

/**
 * Windows gives the keyboard to the next window when one is minimized. Closed at
 * once, it would go back to the popup. The next one can be Nestor's main window,
 * shown over the app in front without a click: a disabled window is passed over.
 */
function minimizeTaker(taker: BaseWindow) {
  const others = inFront
    ? []
    : BrowserWindow.getAllWindows().filter((other) => other.isEnabled());
  for (const other of others) other.setEnabled(false);
  taker.minimize();
  for (const other of others) other.setEnabled(true);
}

/**
 * An unseen window takes the keyboard from the one that has it, and goes. Not
 * blur(): on a Mac that takes the window out and in again, so it fades for a
 * moment and its page's focus moves to another control; on Windows the taskbar
 * gets the keyboard, not the app behind.
 */
export function letKeyboardGo() {
  const taker = new BaseWindow({
    // Taking the keyboard, a panel doesn't bring Nestor to the front. On
    // Windows a toolbar has no taskbar button.
    type: process.platform === "darwin" ? "panel" : "toolbar",
    // In the corner, where it can't take the mouse from the meeting.
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    frame: false,
    opacity: 0,
    show: false,
  });
  taker.show();
  if (process.platform === "win32") minimizeTaker(taker);
  keepKeyboard(taker, () => taker.destroy());
}

/**
 * The person went to Nestor itself. app.isActive() is true as soon as one of
 * its windows has the keyboard, also the popup over a meeting.
 */
let inFront = false;

/** On Windows it is in front from a click in it until another app is. */
function followFront(window: BrowserWindow) {
  const left = () =>
    setImmediate(() => {
      if (!BrowserWindow.getFocusedWindow()) inFront = false;
    });
  inFront = window.isFocused();
  window.on("focus", () => (inFront = true));
  app.on("browser-window-blur", left);
  window.once("closed", () => app.off("browser-window-blur", left));
}

/**
 * The popup also gets the keyboard when the person minimizes the main window
 * from another app. A Mac tells only once it has it, so it is given back then.
 */
export function giveKeyboardBack(window: BrowserWindow): void {
  if (process.platform !== "darwin") return followFront(window);
  inFront = app.isActive();
  const came = () => (inFront = true);
  const left = () => (inFront = false);
  app.on("did-become-active", came);
  app.on("did-resign-active", left);
  window.on("minimize", () => {
    if (!inFront && BrowserWindow.getFocusedWindow()) letKeyboardGo();
  });
  window.once("closed", () => {
    app.off("did-become-active", came);
    app.off("did-resign-active", left);
  });
}

/**
 * One level under all other windows, until the person goes to it or to Nestor
 * (a popup can get the keyboard then). Not blur(), which also puts a window
 * behind: that takes it out and in again, and the page's focus is lost.
 */
function keepBehind(window: BrowserWindow) {
  if (window.isAlwaysOnTop()) return;
  window.setAlwaysOnTop(true, "normal", -1);
  const back = () => {
    window.off("focus", back);
    app.off("did-become-active", back);
    if (!window.isDestroyed()) window.setAlwaysOnTop(false);
  };
  window.on("focus", back);
  app.on("did-become-active", back);
}

/**
 * Shown again while the app in front keeps the keyboard. A Mac puts it over
 * that app, where it takes the mouse from it. With `behind`, it goes behind the
 * others there before it is seen.
 */
export function showQuietly(window: BrowserWindow, behind = true): void {
  keepOutOfDock("hide everything", false);
  leavingDock.get(window)?.();
  if (process.platform !== "darwin") return window.showInactive();
  keepKeyboard(window, () => {
    keepFocusedControl(window);
    if (behind) keepBehind(window);
    else window.setAlwaysOnTop(false);
    window.showInactive();
  });
}

/** A Mac's hidden window fades out for about a quarter of a second. */
const FADED_MS = 500;

/** Minimized windows on their way out of the Dock. Each can be seen again at once. */
const leavingDock = new WeakMap<BrowserWindow, () => void>();

/**
 * A Mac can't hide a minimized window: its small picture stays in the Dock. So
 * it leaves the Dock first, unseen and untouched, and is hidden once it is out:
 * before that a Mac ignores it. Opened meanwhile, it isn't hidden any more.
 */
function takeOutOfDock(window: BrowserWindow, hideIcon: boolean) {
  if (leavingDock.has(window)) return;
  let faded: NodeJS.Timeout | undefined;
  const out = () => {
    putAway(window, hideIcon);
    faded = setTimeout(seen, FADED_MS);
  };
  const seen = () => {
    clearTimeout(faded);
    leavingDock.delete(window);
    if (window.isDestroyed()) return;
    window.off("restore", out);
    window.setOpacity(1);
    window.setIgnoreMouseEvents(false);
  };
  leavingDock.set(window, seen);
  window.setIgnoreMouseEvents(true);
  window.setOpacity(0);
  window.once("restore", out);
  keepKeyboard(window, () => window.restore());
}

/** What one press hides, which can be several windows. A Mac still calls them visible. */
const going = new Set<BrowserWindow>();

/**
 * With its window gone, a Mac's Nestor stays in front and what is typed goes
 * nowhere. So the app that was in front before gets the keyboard at once, not
 * only when the window has faded out. In the Dock, only hiding Nestor does that
 * without a change there; windows still wanted come back behind the others.
 */
function giveAppBefore(gone: BrowserWindow) {
  if (process.platform !== "darwin") return;
  going.add(gone);
  if (going.size > 1) return;
  // Once all windows of this press are gone, still before the fade.
  queueMicrotask(() => {
    const wanted = BrowserWindow.getAllWindows().filter(
      (window) => window.isVisible() && !going.has(window),
    );
    going.clear();
    if (!app.isActive()) return;
    if (outOfDock()) return stepBack();
    app.hide();
    if (!wanted.length) return app.show();
    onceBehind(() =>
      wanted.forEach((window) => window.isDestroyed() || showQuietly(window)),
    );
  });
}

/**
 * Hides the popup or a note. Had it the keyboard over another app, a Mac would
 * give that to Nestor's main window and put it over that app, and Windows would
 * leave it with the hidden popup.
 */
export function hidePopup(window: BrowserWindow): void {
  if (process.platform === "win32" && window.isFocused()) letKeyboardGo();
  if (process.platform !== "darwin" || inFront || !window.isFocused())
    return window.hide();
  keepKeyboard(window, () => window.hide());
  giveAppBefore(window);
}

/** Those that already wait to be shown again. */
const putAwayNow = new WeakSet<BrowserWindow>();

/** Hide everything also hides the Dock icon. An ordinary close respects the Mac icon settings. */
export function putAway(window: BrowserWindow, hideIcon = true): void {
  if (process.platform === "darwin" && window.isMinimized())
    return takeOutOfDock(window, hideIcon);
  const focused = window.isFocused();
  keepKeyboard(window, () => window.hide());
  // Windows leaves the keyboard with a hidden window: what is typed next goes
  // nowhere. Minimizing the window itself hands it on too, but shown again that
  // one counts as active, and a click in the popup brings it over the meeting.
  if (process.platform === "win32" && focused) letKeyboardGo();
  keepOutOfDock("hide everything", hideIcon);
  giveAppBefore(window);
  if (putAwayNow.has(window)) return;
  putAwayNow.add(window);
  const shown = () => {
    // A Mac says so a moment later, when it can be hidden again already.
    if (!window.isVisible()) return;
    window.off("show", shown);
    putAwayNow.delete(window);
    keepOutOfDock("hide everything", false);
  };
  window.on("show", shown);
}

interface CloseNote {
  inCall: boolean;
  /** Nothing may come over the meeting: the next close outside stealth says it. */
  stealth: boolean;
  /** Nestor's icon is in the menu bar or the notification area. */
  icon: boolean;
}

/** Closing the window leaves Nestor running: calls, applications and searches go on. */
export function hideWindow(window: BrowserWindow, note: CloseNote): void {
  const hide = () => putAway(window, false);
  // A full-screen Mac window leaves an empty black space behind when hidden.
  if (process.platform === "darwin" && window.isFullScreen()) {
    window.once("leave-full-screen", hide);
    window.setFullScreen(false);
  } else hide();
  if (!note.stealth) explainOnce(window, note);
}

function howToReopen(icon: boolean) {
  if (process.platform !== "darwin")
    return "Open Nestor from its icon near the clock. To quit, right-click it.";
  return icon
    ? "Open Nestor from its icon in the menu bar. To quit, click it and choose Quit Nestor."
    : "Click this notification to reopen Nestor. To quit, open it and press Command-Q.";
}

function explainOnce(window: BrowserWindow, { inCall, icon }: CloseNote) {
  const seen = path.join(
    resolveDesktopUserDataDirectory(app),
    "close-note-shown",
  );
  if (existsSync(seen)) return;
  try {
    writeFileSync(seen, "");
  } catch {
    // It would only be said again next time.
  }
  showAppNotification(
    {
      title: inCall ? "Your call goes on" : "Nestor is still running",
      body: howToReopen(icon),
    },
    () => showWindow(window),
  );
}
