import {
  LIVE_ASSISTANT_CHANNELS,
  type LiveAssistantSettings,
  type LivePopupCommand,
  type LivePopupLook,
  type LivePopupView,
} from "@nestor/contracts";
import type { BrowserWindow } from "electron";
import { resizePopup } from "./popup-place";

type Settings = LiveAssistantSettings["popup"];

function viewFor(stealth: boolean, dim: boolean): LivePopupView {
  if (stealth) return "stealth";
  return dim ? "dimmed" : "normal";
}

/** Dimmed, in percent. */
const DIMMED = 42;

/** How strong all of a window is, in percent. Dimmed is never stronger than what the person chose. */
function opacity(settings: Settings, dim: boolean) {
  return dim ? Math.min(DIMMED, settings.opacity) : settings.opacity;
}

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
 * Appearance is transient. Pinned windows receive only their own display state.
 * In stealth no window takes a click, the mouse or focus: the meeting's page
 * under them can't tell they are there.
 */
export function createPopupLayer(settings: Settings) {
  const windows = new Map<number, BrowserWindow>();
  const ignored = new WeakSet<BrowserWindow>();
  const solid = solidWindows();
  /** Someone chose "Dim for now". Working in one window never dims the others. */
  let dim = false;
  let inCall = false;
  const stealth = () => inCall && settings.stealth;

  function paint(window: BrowserWindow) {
    if (window.isDestroyed()) return;
    const view = viewFor(stealth(), dim);
    const through = stealth();
    if (ignored.has(window) !== through) {
      // Never setFocusable: on Windows taking it away deactivates the window,
      // and Windows then activates the next one, not the meeting. Without
      // clicks nothing focuses it, and Nestor itself doesn't in stealth.
      window.setIgnoreMouseEvents(through);
      if (through) ignored.add(window);
      else ignored.delete(window);
    }
    window.setOpacity(solid.has(window) ? 1 : opacity(settings, dim) / 100);
    const look: LivePopupLook = { view, textSize: settings.textSize };
    window.webContents.send(LIVE_ASSISTANT_CHANNELS.popupView, look);
  }
  function select(next: boolean) {
    if (dim === next) return;
    dim = next;
    windows.forEach(paint);
  }
  return {
    /** `opaque`: readable whatever the opacity being chosen in it. */
    track(window: BrowserWindow, opaque: boolean) {
      if (opaque) solid.keep(window);
      const id = window.webContents.id;
      windows.set(id, window);
      window.once("closed", () => {
        windows.delete(id);
        if (!windows.size) select(false);
      });
      window.once("ready-to-show", () => paint(window));
    },
    apply(next: Settings) {
      const changed =
        settings.opacity !== next.opacity ||
        settings.textSize !== next.textSize ||
        settings.stealth !== next.stealth;
      settings = next;
      if (changed) windows.forEach(paint);
    },
    reset: () => select(false),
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
        | { cv: true }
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
      if (command === "restore") return select(false);
      if (stealth() || !window.isVisible()) return;
      if (typeof command === "object")
        return resizePopup(window, command.resize);
      select(true);
    },
  };
}
