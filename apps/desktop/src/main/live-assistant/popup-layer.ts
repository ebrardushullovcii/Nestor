import {
  LIVE_ASSISTANT_CHANNELS,
  type LivePopupCommand,
  type LivePopupView,
} from "@nestor/contracts";
import type { BrowserWindow } from "electron";
import { resizePopup } from "./popup-resize";

/** Appearance is transient. Pinned windows receive only their own display state. */
export function createPopupLayer() {
  const windows = new Map<number, BrowserWindow>();
  let selection: number | "all" | null = null;

  function paint(window: BrowserWindow) {
    if (window.isDestroyed()) return;
    const view: LivePopupView =
      selection === null
        ? "normal"
        : selection === window.webContents.id
          ? "focused"
          : "dimmed";
    window.setOpacity(view === "dimmed" ? 0.42 : 1);
    window.webContents.send(LIVE_ASSISTANT_CHANNELS.popupView, view);
  }
  function select(next: typeof selection) {
    if (selection === next) return;
    selection = next;
    windows.forEach(paint);
  }
  return {
    track(window: BrowserWindow) {
      const id = window.webContents.id;
      windows.set(id, window);
      window.once("closed", () => {
        windows.delete(id);
        if (selection === id || !windows.size) select(null);
      });
      window.once("ready-to-show", () => paint(window));
    },
    reset: () => select(null),
    command(
      sender: number,
      command: Exclude<LivePopupCommand, { pinId: number }>,
    ) {
      const window = windows.get(sender);
      if (!window) return;
      if (typeof command === "object")
        return resizePopup(window, command.resize);
      if (command === "read") return paint(window);
      if (command === "restore") return select(null);
      if (!window.isVisible()) return;
      select(command === "dim" ? "all" : sender);
    },
  };
}
