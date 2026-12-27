import { appBehindToFront } from "@nestor/os-integration";
import {
  app,
  screen,
  type BrowserWindow,
  type Point,
  type Rectangle,
  type Size,
} from "electron";
import { meetingHelper } from "../native-helpers";
import { closeQuietly } from "../../setup/background-window";
import { rememberBounds } from "./popup-native";
import { barBounds, placeOf, putAt, resizeAt } from "./popup-place";
import type { createRegistry } from "./popup-registry";

/** Until its page says how big its rows are. It isn't seen before that. */
const UNKNOWN = { width: 150, height: 360 };

interface Around {
  /** Where the person left it. */
  readonly saved: Rectangle | null;
  readonly onBounds: (bounds: Rectangle) => void;
  readonly popup: Rectangle;
  /** The popup's controls, while they are detached. */
  readonly strip: Rectangle | undefined;
}

/**
 * A press on it makes a Mac's Nestor the front app, though it never has the
 * keyboard: what is typed next would go nowhere. So the app behind is in front
 * again at once. While Nestor is really in use, it stays there.
 */
async function stayBehind() {
  if (process.platform !== "darwin" || app.isActive()) return;
  await appBehindToFront(meetingHelper()).catch(() => undefined);
}

/** The call's shortcuts at the side of the screen. It is only looked at and never has the keyboard. */
export function createShortcutBar(
  registry: ReturnType<typeof createRegistry>,
  around: () => Around,
) {
  let window: BrowserWindow | null = null;
  let flush: (() => void) | undefined;
  /** Where Nestor put it or last saved it. */
  let put: Rectangle | undefined;
  /** Since the pointer went down on it. */
  let held: { readonly cursor: Point; readonly place: Rectangle } | undefined;
  function firstPlace(size?: Size) {
    const { saved, ...others } = around();
    return barBounds(size ?? saved ?? UNKNOWN, saved, others);
  }
  function moved(bounds: Rectangle) {
    if (bounds.x === put?.x && bounds.y === put.y) return;
    put = bounds;
    around().onBounds(bounds);
  }
  function show() {
    if (window) return;
    const opened = registry.open(firstPlace(), "shortcuts");
    window = opened;
    put = undefined;
    registry.suppress(opened.webContents.id, true);
    flush = rememberBounds(opened, moved);
    opened.once("closed", () => {
      if (window === opened) window = null;
    });
  }
  function close() {
    flush?.();
    flush = undefined;
    const closing = window;
    window = null;
    if (closing && !closing.isDestroyed()) closeQuietly(closing);
  }
  return {
    commands: {
      showShortcuts: show,
      /** Whether it is there now. */
      toggleShortcuts() {
        if (window) close();
        else show();
        return !!window;
      },
    },
    close,
    bounds: () => window?.getBounds(),
    /** Not by the system: that says nothing of a press that moves nothing. */
    drag(sender: number, step: "start" | "move" | "end"): void | Promise<void> {
      if (window?.webContents.id !== sender) return;
      const now = placeOf(window);
      const cursor = screen.getCursorScreenPoint();
      if (step === "start") held = { cursor, place: now };
      // A Mac brings Nestor to the front once the button is let go.
      if (step === "end") return stayBehind();
      if (!held || registry.layer.stealth()) return;
      const x = held.place.x + cursor.x - held.cursor.x;
      const y = held.place.y + cursor.y - held.cursor.y;
      putAt(window, { ...now, x, y });
    },
    /** As big as its rows, which change with the shortcuts. */
    fit(sender: number, size: Size) {
      if (window?.webContents.id !== sender) return;
      const bar = window;
      if (put) resizeAt(bar, size);
      else putAt(bar, firstPlace(size));
      put = placeOf(bar);
      registry.suppress(sender, false);
    },
  };
}
