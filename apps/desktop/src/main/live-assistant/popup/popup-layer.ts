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
  focus: number | "all" | null;
  controls: number | null;
}

function viewFor(id: number, state: Appearance, idle: boolean): LivePopupView {
  if (state.controls === id) return "click-through";
  if (idle || state.controls !== null) return "dimmed";
  if (state.focus === null) return "normal";
  return state.focus === id ? "focused" : "dimmed";
}

/** Appearance is transient. Pinned windows receive only their own display state. */
export function createPopupLayer(settings: Settings) {
  const windows = new Map<number, BrowserWindow>();
  const ignored = new WeakSet<BrowserWindow>();
  const solid = new WeakSet<BrowserWindow>();
  const state: Appearance = { focus: null, controls: null };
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
    window.setOpacity(opacity(view, solid.has(window)) / 100);
    window.webContents.send(LIVE_ASSISTANT_CHANNELS.popupView, view);
  }
  function opacity(view: LivePopupView, always: boolean) {
    if (always) return 100;
    return view === "dimmed"
      ? Math.min(settings.dimOpacity, settings.opacity)
      : settings.opacity;
  }
  function select(focus: Appearance["focus"], controls: number | null = null) {
    idle.wake();
    if (state.focus === focus && state.controls === controls) return;
    state.focus = focus;
    state.controls = controls;
    windows.forEach(paint);
  }
  return {
    /** `opaque`: readable whatever the opacity being chosen in it. */
    track(window: BrowserWindow, opaque: boolean) {
      if (opaque) solid.add(window);
      const id = window.webContents.id;
      windows.set(id, window);
      window.once("closed", () => {
        windows.delete(id);
        idle.visibility(window, false);
        if (state.focus === id || state.controls === id || !windows.size)
          select(null);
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
        select(null, controls.webContents.id);
    },
    reset: () => select(null),
    command(
      sender: number,
      command: Exclude<
        LivePopupCommand,
        { pinId: number } | { toolbar: string } | { settings: string }
      >,
    ) {
      const window = windows.get(sender);
      if (!window) return;
      if (command === "read") return paint(window);
      if (command === "restore") return select(null);
      if (state.controls !== null || !window.isVisible()) return;
      if (typeof command === "object")
        return resizePopup(window, command.resize);
      select(command === "dim" ? "all" : sender);
    },
  };
}
