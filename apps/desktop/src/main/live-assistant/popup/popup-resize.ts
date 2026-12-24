import { resizedBounds } from "./popup-bounds";
import { placeOf, putAt } from "./popup-place";
import type { LiveResizeEdge } from "@nestor/contracts";
import {
  screen,
  type BrowserWindow,
  type Point,
  type Rectangle,
  type Size,
} from "electron";

interface Drag {
  bounds: Rectangle;
  edge: LiveResizeEdge;
  origin: Point;
  minimum: Size;
}
const drags = new WeakMap<BrowserWindow, Drag>();

// Both the cursor and window bounds are in Electron's screen DIPs. The
// renderer can request a drag only for itself and never supplies coordinates.
export function resizePopup(
  window: BrowserWindow,
  action: LiveResizeEdge | "move" | "end",
) {
  if (process.platform !== "win32" && process.platform !== "darwin") return;
  if (!window.isResizable()) return;
  const drag = drags.get(window);
  if (action === "end" || !window.isVisible()) drags.delete(window);
  if (!window.isVisible()) return;
  const cursor = screen.getCursorScreenPoint();
  if (action !== "move" && action !== "end") {
    const [width, height] = window.getMinimumSize();
    drags.set(window, {
      bounds: placeOf(window),
      edge: action,
      origin: cursor,
      minimum: { width: width!, height: height! },
    });
  } else if (drag) {
    putAt(
      window,
      resizedBounds(drag.bounds, drag.edge, {
        dx: cursor.x - drag.origin.x,
        dy: cursor.y - drag.origin.y,
        minimum: drag.minimum,
      }),
    );
  }
}
