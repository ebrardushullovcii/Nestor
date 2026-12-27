import {
  LIVE_ASSISTANT_CHANNELS,
  type LiveAssistantEvent,
} from "@nestor/contracts";
import { BrowserWindow, type WebContents } from "electron";
import {
  isLeavingDock,
  minimizeAway,
  putAway,
  showQuietly,
  showWindow,
} from "../../setup/background-window";
import { getRegisteredMainWindow } from "../../setup/finished-work-notifier-instance";
import { isWorkspace } from "./window-protection";

export interface EventBroadcast {
  readonly finishCapture: (sessionId: string) => Promise<void>;
  readonly captureFinished: (sender: WebContents, sessionId: string) => void;
  readonly hasWorkspace: () => boolean;
  readonly add: (contents: WebContents) => void;
  /**
   * `quietly` (stealth): nothing of it is left in the Dock or taskbar, and it
   * comes back without taking the keyboard from the app in front.
   */
  readonly minimize: (hidden: boolean, quietly?: boolean) => void;
  /** Hide everything minimized the main window, and they haven't opened it since. */
  readonly minimized: () => boolean;
  /** Brings the window with the call forward, when only it can go on. */
  readonly reveal: () => void;
  readonly send: (event: LiveAssistantEvent) => void;
}

/** Only the workspace that owns the recorder can acknowledge its final upload. */
function captureRequests() {
  const waiting = new Map<
    WebContents,
    { sessionId: string; done: () => void }
  >();
  function finish(contents: WebContents, sessionId: string) {
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        waiting.delete(contents);
        resolve();
      };
      // A crashed or reloading workspace must not prevent ending a call.
      const timer = setTimeout(done, 2000);
      waiting.set(contents, { sessionId, done });
      contents.send(LIVE_ASSISTANT_CHANNELS.finishCapture, sessionId);
    });
  }
  return {
    finish,
    acknowledge: (sender: WebContents, sessionId: string) => {
      const pending = waiting.get(sender);
      if (pending?.sessionId === sessionId) pending.done();
    },
    remove(contents: WebContents) {
      waiting.get(contents)?.done();
    },
  };
}

// A native hide notification can arrive after the window has disappeared.
// Publish explicit requests immediately and coalesce the later OS events.
const hiddenRenderers = new WeakSet<WebContents>();
export function setRendererHidden(contents: WebContents, hidden: boolean) {
  if (hiddenRenderers.has(contents) === hidden) return;
  if (hidden) hiddenRenderers.add(contents);
  else hiddenRenderers.delete(contents);
  const event: LiveAssistantEvent = { type: "window-visibility", hidden };
  contents.send(LIVE_ASSISTANT_CHANNELS.event, event);
}

/** On macOS a hidden BrowserWindow can still report a visible document.
 * Only its own renderer should defer painting. Audio and events continue. */
function trackVisibility(contents: WebContents) {
  const window = BrowserWindow.fromWebContents(contents);
  if (!window || window.isDestroyed()) return;
  const sync = () => {
    if (!contents.isDestroyed() && !window.isDestroyed())
      setRendererHidden(contents, !window.isVisible() || window.isMinimized());
  };
  window.on("hide", sync);
  window.on("minimize", sync);
  window.on("show", sync);
  window.on("restore", sync);
  sync();
  contents.once("destroyed", () => {
    window.off("hide", sync);
    window.off("minimize", sync);
    window.off("show", sync);
    window.off("restore", sync);
  });
}

/**
 * Windows brings a minimized window back as it was without making it active; a
 * Mac can't, so in stealth it stays in the Dock until clicked.
 */
function restore(window: BrowserWindow, quietly: boolean) {
  if (!quietly) window.restore();
  else if (process.platform === "win32") window.showInactive();
}

/**
 * Takes the main window out of view, whichever page it shows, and brings it
 * back. A minimized one leaves a small picture of itself in a Mac's Dock, which
 * a shared screen shows. So in stealth it is hidden instead. Not a Mac's
 * full-screen one: that leaves an empty black screen. One the person minimized
 * is hidden too, and stays so until they open it: it was out of view before.
 * One they opened since is theirs again: closed later, it stays closed.
 */
function mainWindowAway() {
  const away = new WeakMap<BrowserWindow, "hidden" | "minimized">();
  const watched = new WeakSet<BrowserWindow>();
  function forgetOnceOpened(window: BrowserWindow) {
    if (watched.has(window)) return;
    watched.add(window);
    const opened = () => {
      // A Mac says so a moment later, when it can be out of view again already.
      const inView = window.isVisible() && !window.isMinimized();
      if (inView && !isLeavingDock(window)) away.delete(window);
    };
    window.on("show", opened);
    window.on("restore", opened);
    // All that Windows says of one that was maximized before.
    window.on("maximize", opened);
  }
  return {
    minimized: (window: BrowserWindow) => away.get(window) === "minimized",
    hide(window: BrowserWindow, quietly: boolean) {
      const ours = away.has(window);
      // Only what this press takes away comes back, not what an earlier call's did.
      away.delete(window);
      if (quietly && window.isMinimized()) {
        // Minimized by the press before stealth, it still comes back.
        if (ours) away.set(window, "hidden");
        return putAway(window);
      }
      if (!window.isVisible() || window.isMinimized()) return;
      forgetOnceOpened(window);
      const ownScreen = process.platform === "darwin" && window.isFullScreen();
      if (quietly && !ownScreen) {
        away.set(window, "hidden");
        putAway(window);
      } else {
        away.set(window, "minimized");
        minimizeAway(window);
      }
    },
    bringBack(window: BrowserWindow, quietly: boolean) {
      const how = away.get(window);
      away.delete(window);
      if (how === "hidden") showQuietly(window);
      if (how === "minimized" && window.isMinimized()) restore(window, quietly);
    },
  };
}

export function createEventBroadcast(): EventBroadcast {
  const subscribers = new Set<WebContents>();
  const capture = captureRequests();
  const away = mainWindowAway();
  return {
    async finishCapture(sessionId) {
      await Promise.all(
        [...subscribers]
          .filter(isWorkspace)
          .map((contents) => capture.finish(contents, sessionId)),
      );
    },
    captureFinished: capture.acknowledge,
    hasWorkspace: () => [...subscribers].some(isWorkspace),
    minimize(hidden, quietly = false) {
      const window = getRegisteredMainWindow();
      if (!window || window.isDestroyed()) return;
      if (hidden) away.hide(window, quietly);
      else away.bringBack(window, quietly);
    },
    minimized() {
      const window = getRegisteredMainWindow();
      return !!window && away.minimized(window);
    },
    reveal() {
      showWindow(getRegisteredMainWindow());
    },
    add(contents) {
      if (subscribers.has(contents)) return;
      subscribers.add(contents);
      trackVisibility(contents);
      contents.once("destroyed", () => {
        capture.remove(contents);
        subscribers.delete(contents);
      });
    },
    send(event) {
      for (const contents of subscribers) {
        if (contents.isDestroyed()) subscribers.delete(contents);
        else contents.send(LIVE_ASSISTANT_CHANNELS.event, event);
      }
    },
  };
}
