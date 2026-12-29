import {
  LIVE_ASSISTANT_CHANNELS,
  type LiveAssistantEvent,
} from "@nestor/contracts";
import { BrowserWindow, type WebContents } from "electron";
import {
  putAway,
  showQuietly,
  showWindow,
} from "../../setup/background-window";
import { keepOutOfDock } from "../../setup/dock-presence";
import { getRegisteredMainWindow } from "../../setup/finished-work-notifier-instance";
import { isWorkspace } from "./window-protection";

export interface EventBroadcast {
  readonly finishCapture: (sessionId: string) => Promise<void>;
  readonly captureFinished: (sender: WebContents, sessionId: string) => void;
  readonly hasWorkspace: () => boolean;
  readonly add: (contents: WebContents) => void;
  /** Hides the main window, or brings it back: in `stealth` behind the app in front. */
  readonly hideMain: (hidden: boolean, stealth: boolean) => void;
  /** Nestor quits: the main window isn't brought back for its last moments. */
  readonly leave: () => void;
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
 * Takes the main window out of view, whichever page it shows, and brings it
 * back. It is hidden, not minimized: a minimized one takes half a second to
 * reach a Mac's Dock, and leaves a small picture there that a shared screen
 * shows. Not a Mac's full-screen one: that leaves an empty black screen. One
 * the person minimized is hidden too, and stays so until they open it: it was
 * out of view before. One they opened since is theirs again: closed later, it
 * stays closed.
 */
function mainWindowAway() {
  const away = new WeakSet<BrowserWindow>();
  const watched = new WeakSet<BrowserWindow>();
  function forgetOnceOpened(window: BrowserWindow) {
    if (watched.has(window)) return;
    watched.add(window);
    const opened = () => {
      // A Mac says so a moment later, when it can be out of view again already.
      if (window.isVisible() && !window.isMinimized()) away.delete(window);
    };
    window.on("show", opened);
    window.on("restore", opened);
    // All that Windows says of one that was maximized before.
    window.on("maximize", opened);
  }
  return {
    hide(window: BrowserWindow) {
      // Only what this press takes away comes back, not what an earlier call's did.
      away.delete(window);
      if (process.platform === "darwin" && window.isFullScreen()) return;
      if (!window.isMinimized()) {
        if (!window.isVisible()) {
          // The Dock icon can stay after an ordinary close.
          keepOutOfDock("hide everything", true);
          return;
        }
        forgetOnceOpened(window);
        away.add(window);
      }
      putAway(window);
    },
    bringBack(window: BrowserWindow, stealth: boolean) {
      keepOutOfDock("hide everything", false);
      // Not made active: Windows doesn't let it in front of another app, but
      // Nestor takes it for active then, and a click in the popup puts it there.
      if (away.delete(window)) showQuietly(window, stealth);
    },
  };
}

export function createEventBroadcast(): EventBroadcast {
  const subscribers = new Set<WebContents>();
  const capture = captureRequests();
  const away = mainWindowAway();
  let leaving = false;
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
    hideMain(hidden, stealth) {
      const window = getRegisteredMainWindow();
      if (!window || window.isDestroyed()) return;
      if (hidden) away.hide(window);
      else if (!leaving) away.bringBack(window, stealth);
    },
    leave() {
      leaving = true;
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
