import type { LiveResizeEdge } from "@nestor/contracts";
import { screen, type Rectangle, type Size } from "electron";
import { STRIP } from "./strip-menu";

/** The whole of it on this screen, smaller where that has no room. */
export function inside(bounds: Rectangle, area: Rectangle): Rectangle {
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  return {
    width,
    height,
    x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
  };
}

/** Any part of it is on this screen. */
const touches = (it: Rectangle, { bounds: b }: Electron.Display) =>
  it.x < b.x + b.width &&
  it.x + it.width > b.x &&
  it.y < b.y + b.height &&
  it.y + it.height > b.y;

/** Where it was, all of it in view again. Top right when that screen is gone. */
export function liveBounds(saved: Rectangle | null): Rectangle {
  if (saved && screen.getAllDisplays().some((one) => touches(saved, one)))
    return inside(saved, screen.getDisplayMatching(saved).workArea);
  const area = screen.getPrimaryDisplay().workArea;
  const { width, height } = saved ?? { width: 420, height: 560 };
  const x = area.x + area.width - width - 24;
  return inside({ width, height, x, y: area.y + 24 }, area);
}

/**
 * Place new references beside the answer window, cascading on smaller displays.
 * The place of the strip stays free, whether that is detached now or later.
 */
export function pinBounds(
  live: Rectangle,
  count: number,
  grouped: boolean,
): Rectangle {
  const area = screen.getDisplayMatching(live).workArea;
  const width = Math.min(380, area.width),
    height = Math.min(grouped ? 540 : 360, area.height);
  const offset = (count % 8) * 28;
  const strip = besideBounds(live, STRIP) ?? { x: area.x, width: STRIP.width };
  const left = Math.min(live.x, strip.x) - width - 12;
  const right = Math.max(live.x + live.width, strip.x + strip.width) + 12;
  const start =
    left >= area.x
      ? left
      : right + width <= area.x + area.width
        ? right
        : area.x + STRIP.width + 12;
  return {
    width,
    height,
    x: Math.max(
      area.x,
      Math.min(
        area.x + area.width - width,
        start + (start === left ? -offset : offset),
      ),
    ),
    y: Math.min(area.y + area.height - height, area.y + 24 + offset),
  };
}

export function resizedBounds(
  bounds: Rectangle,
  edge: LiveResizeEdge,
  { dx, dy, minimum }: { dx: number; dy: number; minimum: Size },
): Rectangle {
  const west = edge.includes("w");
  const north = edge.includes("n");
  const width = Math.max(
    minimum.width,
    bounds.width + (west ? -dx : edge.includes("e") ? dx : 0),
  );
  const height = Math.max(
    minimum.height,
    bounds.height + (north ? -dy : edge.includes("s") ? dy : 0),
  );
  return {
    x: bounds.x + (west ? bounds.width - width : 0),
    y: bounds.y + (north ? bounds.height - height : 0),
    width,
    height,
  };
}

const GAP = 8;
/**
 * A window of this width next to another, on the side that has room. The far
 * side is taken by the detached strip when there is one, so `clear` is what
 * both sides must stay off.
 */
export function besideBounds(
  anchor: Rectangle,
  { width, height }: Size,
  clear: Rectangle = anchor,
): Rectangle | null {
  const area = screen.getDisplayMatching(anchor).workArea;
  const right = Math.max(anchor.x + anchor.width, clear.x + clear.width) + GAP;
  const left = Math.min(anchor.x, clear.x) - GAP - width;
  const x =
    right + width <= area.x + area.width
      ? right
      : left >= area.x
        ? left
        : undefined;
  if (x === undefined) return null;
  const tall = Math.min(height, area.height);
  return {
    x,
    width,
    height: tall,
    y: Math.max(area.y, Math.min(anchor.y, area.y + area.height - tall)),
  };
}
