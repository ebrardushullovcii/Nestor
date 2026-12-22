import type { LiveResizeEdge } from "@nestor/contracts";
import { screen, type Rectangle, type Size } from "electron";

export function liveBounds(saved: Rectangle | null): Rectangle {
  if (
    saved &&
    screen
      .getAllDisplays()
      .some(
        ({ workArea: a }) =>
          saved.x + saved.width > a.x + 60 &&
          saved.x < a.x + a.width - 60 &&
          saved.y >= a.y &&
          saved.y < a.y + a.height - 40,
      )
  )
    return saved;
  const area = screen.getPrimaryDisplay().workArea;
  return {
    width: 420,
    height: 560,
    x: area.x + area.width - 444,
    y: area.y + 24,
  };
}

/** Place new references beside the answer window, cascading on smaller displays. */
export function pinBounds(
  live: Rectangle,
  count: number,
  grouped: boolean,
): Rectangle {
  const area = screen.getDisplayMatching(live).workArea;
  const width = Math.min(380, area.width),
    height = Math.min(grouped ? 540 : 360, area.height);
  const offset = (count % 8) * 28;
  const left = live.x - width - 12;
  const start =
    left >= area.x && left + width <= area.x + area.width ? left : area.x + 20;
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
