import type { BrowserWindow } from "electron";
import type { createRegistry } from "./popup-registry";

// The native window can appear before React has mounted its restore control.
// Require both visibility and a subscribed renderer before releasing input.
export function createRecoveryControl(
  registry: ReturnType<typeof createRegistry>,
) {
  const subscribed = new WeakSet<BrowserWindow>();
  let pending: BrowserWindow | undefined;
  function activate(window: BrowserWindow) {
    if (window !== pending || !subscribed.has(window) || !window.isVisible())
      return;
    pending = undefined;
    registry.layer.clickThrough(window);
  }
  return {
    watch(window: BrowserWindow) {
      window.once("ready-to-show", () => activate(window));
      window.webContents.once("render-process-gone", () => {
        if (!window.isDestroyed()) window.destroy();
      });
      window.once("closed", () => {
        if (window === pending) pending = undefined;
      });
    },
    read(window: BrowserWindow) {
      subscribed.add(window);
      activate(window);
    },
    request(window: BrowserWindow) {
      pending = window;
      activate(window);
    },
    cancel() {
      pending = undefined;
    },
  };
}
