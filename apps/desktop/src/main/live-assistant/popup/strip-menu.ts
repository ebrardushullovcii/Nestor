import { screen, type BrowserWindow } from "electron";

/** The detached strip: the docked one with its border, a grip and all six tiles. */
export const STRIP = { width: 90, height: 372 };
const MENU_WIDTH = 248;

/** A small window can't show a menu outside itself, so the strip grows. */
export function stripMenu(strip: () => BrowserWindow | null) {
  let side: "left" | "right" | undefined;
  function resize(by: number) {
    const window = strip();
    if (!window || window.isDestroyed()) return;
    const bounds = window.getBounds();
    window.setBounds({
      ...bounds,
      width: bounds.width + by,
      x: side === "left" ? bounds.x - by : bounds.x,
    });
  }
  function close() {
    if (!side) return false;
    resize(-MENU_WIDTH);
    side = undefined;
    return true;
  }
  return {
    side: () => side,
    close,
    forget() {
      side = undefined;
    },
    toggle() {
      const window = strip();
      if (close() || !window) return;
      const { x, width } = window.getBounds();
      const { workArea: area } = screen.getDisplayMatching(window.getBounds());
      side = x + width + MENU_WIDTH <= area.x + area.width ? "right" : "left";
      resize(MENU_WIDTH);
    },
  };
}
