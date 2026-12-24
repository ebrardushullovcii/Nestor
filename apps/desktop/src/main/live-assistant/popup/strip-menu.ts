import { screen, type BrowserWindow } from "electron";
import { placeOf, putAt } from "./popup-place";

/** The detached strip: its border, a grip and its six buttons. */
export const STRIP = { width: 46, height: 304 };
/** The longest status, which it also shows while the answers are hidden. */
const STATUS_HEIGHT = 132;
/** What opens beside the strip, and how wide that is. */
const WIDTH = { menu: 256, names: 232 };
const LEFT_MS = 150;

/** A small window can't show its menu or its buttons' names outside itself, so the strip grows. */
export function stripMenu(strip: () => BrowserWindow | null) {
  let open: { what: keyof typeof WIDTH; side: "left" | "right" } | undefined;
  /** The strip itself stays where it is. */
  function show(what?: keyof typeof WIDTH) {
    const window = strip();
    if (!window || window.isDestroyed()) return;
    const now = placeOf(window);
    const x = open?.side === "left" ? now.x + now.width - STRIP.width : now.x;
    const { workArea: area } = screen.getDisplayMatching(now);
    const by = what ? WIDTH[what] : 0;
    const right = x + STRIP.width + by <= area.x + area.width;
    open = what && { what, side: right ? "right" : "left" };
    putAt(window, {
      ...now,
      x: right ? x : x - by,
      width: STRIP.width + by,
    });
  }
  function close() {
    if (!open) return false;
    show();
    return true;
  }
  function pointed() {
    const { x, y, width, height } = strip()!.getBounds();
    const at = screen.getCursorScreenPoint();
    return at.x >= x && at.x < x + width && at.y >= y && at.y < y + height;
  }
  return {
    layout: () => (open ? { [open.what]: open.side } : {}),
    close,
    /** As tall as what it shows, and still on the screen. */
    fit(collapsed: boolean) {
      const window = strip();
      if (!window || window.isDestroyed()) return;
      const now = placeOf(window);
      const { workArea: area } = screen.getDisplayMatching(now);
      const full = STRIP.height + (collapsed ? STATUS_HEIGHT : 0);
      const height = Math.min(full, area.height);
      if (height === now.height) return;
      const y = Math.min(now.y, area.y + area.height - height);
      putAt(window, { ...now, y, height });
    },
    forget() {
      open = undefined;
    },
    toggle() {
      show(open?.what === "menu" ? undefined : "menu");
    },
    /** For as long as the pointer is there. The page doesn't see it leave over the grip. */
    names(left: () => void) {
      if (open) return;
      show("names");
      const timer = setInterval(() => {
        const still = open?.what === "names";
        if (still && pointed()) return;
        clearInterval(timer);
        if (still && close()) left();
      }, LEFT_MS);
    },
  };
}
