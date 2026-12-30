import {
  LIVE_ASSISTANT_CHANNELS,
  type LiveAssistantSettings,
  type LivePopupCommand,
  type LivePopupLook,
} from "@nestor/contracts";
import type { BrowserWindow } from "electron";
import { movePopup, resizePopup } from "./popup-place";

type Settings = LiveAssistantSettings["popup"];

/** Windows that stay readable whatever the opacity: always, or while something is open in them. */
function solidWindows() {
  const always = new WeakSet<BrowserWindow>();
  const held = new WeakSet<BrowserWindow>();
  return {
    keep: (window: BrowserWindow) => always.add(window),
    hold: (window: BrowserWindow, on: boolean) =>
      on ? held.add(window) : held.delete(window),
    has: (window: BrowserWindow) => always.has(window) || held.has(window),
  };
}

/**
 * Pinned windows receive only their own display state.
 * In stealth no window takes a click, the mouse or focus: the meeting's page
 * under them can't tell they are there.
 */
export function createPopupLayer(settings: Settings) {
  const windows = new Map<number, BrowserWindow>();
  const ignored = new WeakSet<BrowserWindow>();
  const solid = solidWindows();
  let inCall = false;
  const stealth = () => inCall && settings.stealth;

  function paint(window: BrowserWindow) {
    if (window.isDestroyed()) return;
    const through = stealth();
    if (ignored.has(window) !== through) {
      // Never setFocusable: on Windows taking it away deactivates the window,
      // and Windows then activates the next one, not the meeting. Without
      // clicks nothing focuses it, and Nestor itself doesn't in stealth.
      window.setIgnoreMouseEvents(through);
      if (through) ignored.add(window);
      else ignored.delete(window);
    }
    window.setOpacity(solid.has(window) ? 1 : settings.opacity / 100);
    const look: LivePopupLook = {
      view: through ? "stealth" : "normal",
      textSize: settings.textSize,
      plainCursor: settings.hideFromScreenShare,
    };
    window.webContents.send(LIVE_ASSISTANT_CHANNELS.popupView, look);
  }
  return {
    /** `opaque`: readable whatever the opacity being chosen in it. */
    track(window: BrowserWindow, opaque: boolean) {
      if (opaque) solid.keep(window);
      const id = window.webContents.id;
      windows.set(id, window);
      window.once("closed", () => {
        windows.delete(id);
      });
      window.once("ready-to-show", () => paint(window));
    },
    apply(next: Settings) {
      const changed =
        settings.opacity !== next.opacity ||
        settings.textSize !== next.textSize ||
        settings.stealth !== next.stealth ||
        settings.hideFromScreenShare !== next.hideFromScreenShare;
      settings = next;
      if (changed) windows.forEach(paint);
    },
    stealth,
    during(call: boolean) {
      inCall = call;
      windows.forEach(paint);
    },
    command(
      sender: number,
      command: Exclude<
        LivePopupCommand,
        | { pinId: number }
        | { toolbar: string }
        | { settings: string }
        | { workspace: true }
        | { cv: true }
        | { fit: object }
      >,
    ) {
      const window = windows.get(sender);
      if (!window) return;
      const opened = typeof command === "object" && "solid" in command;
      if (opened || command === "read") {
        // A page that is loaded again has nothing open.
        solid.hold(window, opened && command.solid);
        return paint(window);
      }
      if (stealth() || !window.isVisible()) return;
      if (typeof command !== "object") return;
      if ("drag" in command) movePopup(window, command.drag);
      else resizePopup(window, command.resize);
    },
  };
}
