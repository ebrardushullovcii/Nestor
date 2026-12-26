import type { BrowserWindow, Rectangle } from "electron";
import { besideBounds } from "./popup-bounds";
import type { createRegistry } from "./popup-registry";

const SIZE = { width: 320, height: 488 };

/** The popup's settings beside it. The answers stay in view while they change. */
export function createSettingsWindow(
  registry: ReturnType<typeof createRegistry>,
  popup: {
    anchor: () => BrowserWindow | null;
    /** The detached strip, so the two never overlap. */
    clear: () => BrowserWindow | null;
    changed: () => void;
  },
) {
  let window: BrowserWindow | null = null;
  function place(): Rectangle | null {
    const anchor = popup.anchor()?.getBounds();
    if (!anchor) return null;
    const strip = popup.clear()?.getBounds();
    const near =
      strip && Math.abs(strip.x - anchor.x) < anchor.width + strip.width * 2;
    return (
      (near ? besideBounds(anchor, SIZE, strip) : null) ??
      besideBounds(anchor, SIZE)
    );
  }
  function follow() {
    const bounds = place();
    if (bounds) window?.setBounds(bounds);
    else close();
  }
  function close() {
    if (window && !window.isDestroyed()) window.destroy();
  }
  function show(bounds: Rectangle) {
    const anchor = popup.anchor();
    const opened = registry.open(bounds, "settings");
    window = opened;
    anchor?.on("move", follow);
    anchor?.on("resize", follow);
    // It was opened by a click, so the keyboard goes there too.
    opened.once("ready-to-show", () => {
      if (!opened.isDestroyed()) opened.focus();
    });
    opened.once("closed", () => {
      if (window === opened) window = null;
      if (anchor && !anchor.isDestroyed()) {
        anchor.off("move", follow);
        anchor.off("resize", follow);
        // Never in stealth: the meeting keeps the keyboard.
        if (anchor.isVisible() && !registry.layer.stealth()) anchor.focus();
      }
      popup.changed();
    });
  }
  return {
    window: () => window,
    open: () => !!window,
    close,
    /** False when there is no room beside the popup. */
    toggle() {
      if (window) {
        close();
        return true;
      }
      const bounds = place();
      if (bounds) show(bounds);
      return !!bounds;
    },
  };
}
