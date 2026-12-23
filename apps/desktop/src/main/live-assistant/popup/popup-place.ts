import { screen, type BrowserWindow, type Rectangle } from "electron";

interface Place {
  /** Where it was put, by the app or by the person. */
  readonly asked: Rectangle;
  /** What the window made of that: at 125 or 150 % it reads a few pixels more. */
  readonly got: Rectangle;
  readonly scale: number;
}
const places = new WeakMap<BrowserWindow, Place>();

function note(window: BrowserWindow, asked: Rectangle) {
  const got = window.getBounds();
  const { scaleFactor: scale } = screen.getDisplayMatching(got);
  places.set(window, { asked, got, scale });
}

/**
 * The place the person or the app chose for a popup window. Anything that puts
 * a window back or changes it starts from this. `getBounds()` is what the
 * window measures, so putting that back makes it grow a little every time.
 */
export function placeOf(window: BrowserWindow): Rectangle {
  const now = window.getBounds();
  const last = places.get(window);
  if (!last) return now;
  const { scaleFactor } = screen.getDisplayMatching(now);
  // Another scale measures the same size differently.
  const sameSize = scaleFactor !== last.scale;
  const { asked, got } = last;
  const place = {
    x: now.x === got.x ? asked.x : now.x,
    y: now.y === got.y ? asked.y : now.y,
    width: sameSize || now.width === got.width ? asked.width : now.width,
    height: sameSize || now.height === got.height ? asked.height : now.height,
  };
  places.set(window, { asked: place, got: now, scale: scaleFactor });
  return place;
}

export function putAt(window: BrowserWindow, next: Rectangle) {
  const { x, y, width, height } = placeOf(window);
  const same =
    x === next.x &&
    y === next.y &&
    width === next.width &&
    height === next.height;
  if (same) return;
  window.setBounds(next);
  note(window, next);
}

/** It was opened here. Showing it the first time can still change its measure. */
export function openedAt(window: BrowserWindow, bounds: Rectangle) {
  note(window, bounds);
  window.once("show", () => note(window, places.get(window)?.asked ?? bounds));
}
