import {
  LIVE_ASSISTANT_CHANNELS,
  type LiveAssistantEvent,
} from "@nestor/contracts";
import { BrowserWindow, type WebContents } from "electron";
import { getRegisteredMainWindow } from "../setup/finished-work-notifier-instance";
import { isWorkspace } from "./window-protection";

export interface EventBroadcast {
  readonly finishCapture: (sessionId: string) => Promise<void>;
  readonly captureFinished: (sender: WebContents, sessionId: string) => void;
  readonly hasWorkspace: () => boolean;
  readonly add: (contents: WebContents) => void;
  /** `quietly`: brought back without taking the keyboard from the app in front (stealth). */
  readonly minimize: (hidden: boolean, quietly?: boolean) => void;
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
 * Windows brings a window back as it was without making it active; a Mac
 * can't, so in stealth it stays in the Dock until clicked.
 */
function bringBack(window: BrowserWindow, quietly: boolean) {
  if (!quietly) window.restore();
  else if (process.platform === "win32") window.showInactive();
}

export function createEventBroadcast(): EventBroadcast {
  const subscribers = new Set<WebContents>();
  const capture = captureRequests();
  const minimizedHere = new Set<WebContents>();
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
      for (const contents of subscribers) {
        if (!isWorkspace(contents)) continue;
        const window = BrowserWindow.fromWebContents(contents);
        if (!window || window.isDestroyed()) continue;
        if (hidden && window.isVisible() && !window.isMinimized()) {
          minimizedHere.add(contents);
          window.minimize();
        }
        if (!hidden && minimizedHere.delete(contents) && window.isMinimized())
          bringBack(window, quietly);
      }
    },
    reveal() {
      const window = getRegisteredMainWindow();
      window?.show();
      window?.focus();
    },
    add(contents) {
      if (subscribers.has(contents)) return;
      subscribers.add(contents);
      trackVisibility(contents);
      const left = () => {
        if (!isWorkspace(contents)) minimizedHere.delete(contents);
      };
      contents.on("did-navigate-in-page", left);
      contents.on("did-navigate", left);
      contents.once("destroyed", () => {
        capture.remove(contents);
        subscribers.delete(contents);
        minimizedHere.delete(contents);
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
