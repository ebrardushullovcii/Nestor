import {
  LIVE_ASSISTANT_CHANNELS,
  type LiveAssistantSettings,
  type LivePopupCommand,
  type LivePopupView,
} from "@nestor/contracts";
import type { BrowserWindow } from "electron";
import { createPopupIdle } from "./popup-idle";
import { resizePopup } from "./popup-resize";

type Settings = LiveAssistantSettings["popup"];
interface Appearance {
  /** Someone chose "Dim for now". Working in one window never dims the others. */
  dim: boolean;
  controls: number | null;
}

function viewFor(id: number, state: Appearance, idle: boolean): LivePopupView {
  if (state.controls === id) return "click-through";
  return idle || state.dim || state.controls !== null ? "dimmed" : "normal";
}

/** How strong all of a window is, in percent. Dimmed is never stronger than what the person chose. */
function opacity(settings: Settings, view: LivePopupView) {
  return view === "dimmed"
    ? Math.min(settings.dimOpacity, settings.opacity)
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
  const idle = createPopupIdle(settings.autoDim, () => windows.forEach(paint));

  function paint(window: BrowserWindow) {
    if (window.isDestroyed()) return;
    const id = window.webContents.id;
    const view = viewFor(id, state, idle.dimmed());
    const through = state.controls !== null && state.controls !== id;
    if (ignored.has(window) !== through) {
      window.setIgnoreMouseEvents(through);
      window.setFocusable(!through);
      if (through) ignored.add(window);
      else ignored.delete(window);
    }
    window.setOpacity(solid.has(window) ? 1 : opacity(settings, view) / 100);
    window.webContents.send(LIVE_ASSISTANT_CHANNELS.popupView, view);
  }
  function select(dim: boolean, controls: number | null = null) {
    idle.wake();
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
        idle.visibility(window, false);
        if (state.controls === id || !windows.size) select(false);
      });
      window.once("ready-to-show", () => paint(window));
    },
    visibility: idle.visibility,
    apply(next: Settings) {
      const changed =
        settings.dimOpacity !== next.dimOpacity ||
        settings.opacity !== next.opacity;
      settings = next;
      idle.enable(next.autoDim);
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
        { pinId: number } | { toolbar: string } | { settings: string }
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
