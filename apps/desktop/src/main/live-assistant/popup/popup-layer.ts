import {
  LIVE_ASSISTANT_CHANNELS,
  type LiveAssistantSettings,
  type LivePopupCommand,
  type LivePopupLook,
  type LivePopupView,
} from "@nestor/contracts";
import type { BrowserWindow } from "electron";
import { resizePopup } from "./popup-resize";

type Settings = LiveAssistantSettings["popup"];
interface Appearance {
  /** Someone chose "Dim for now". Working in one window never dims the others. */
  dim: boolean;
  controls: number | null;
}

function viewFor(id: number, state: Appearance): LivePopupView {
  if (state.controls === id) return "click-through";
  return state.dim || state.controls !== null ? "dimmed" : "normal";
}

/** Dimmed, in percent. */
const DIMMED = 42;

/** How strong all of a window is, in percent. Dimmed is never stronger than what the person chose. */
function opacity(settings: Settings, view: LivePopupView) {
  return view === "dimmed"
    ? Math.min(DIMMED, settings.opacity)
    : settings.opacity;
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

/** Appearance is transient. Pinned windows receive only their own display state. */
export function createPopupLayer(settings: Settings) {
  const windows = new Map<number, BrowserWindow>();
  const ignored = new WeakSet<BrowserWindow>();
  const solid = solidWindows();
  const state: Appearance = { dim: false, controls: null };

  function paint(window: BrowserWindow) {
    if (window.isDestroyed()) return;
    const id = window.webContents.id;
    const view = viewFor(id, state);
    const through = state.controls !== null && state.controls !== id;
    if (ignored.has(window) !== through) {
      window.setIgnoreMouseEvents(through);
      window.setFocusable(!through);
      if (through) ignored.add(window);
      else ignored.delete(window);
    }
    window.setOpacity(solid.has(window) ? 1 : opacity(settings, view) / 100);
    const look: LivePopupLook = { view, textSize: settings.textSize };
    window.webContents.send(LIVE_ASSISTANT_CHANNELS.popupView, look);
  }
  function select(dim: boolean, controls: number | null = null) {
    if (state.dim === dim && state.controls === controls) return;
    state.dim = dim;
    state.controls = controls;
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
        if (state.controls === id || !windows.size) select(false);
      });
      window.once("ready-to-show", () => paint(window));
    },
    apply(next: Settings) {
      const changed =
        settings.opacity !== next.opacity ||
        settings.textSize !== next.textSize;
      settings = next;
      if (changed) windows.forEach(paint);
    },
    clickThrough(controls: BrowserWindow) {
      if (!controls.isDestroyed() && controls.isVisible())
        select(false, controls.webContents.id);
    },
    reset: () => select(false),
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
      if (state.controls !== null || !window.isVisible()) return;
      if (typeof command === "object")
        return resizePopup(window, command.resize);
      select(true);
    },
  };
}
