import { screen, type BrowserWindow, type Rectangle } from "electron";

interface Place {
  /** What the person chose. On a smaller screen the window can't have all of it. */
  readonly chosen: Rectangle;
  /** Where it was put, by the app or by the person. */
  readonly asked: Rectangle;
  /** What the window made of that: at 125 or 150 % it reads a few pixels more. */
  readonly got: Rectangle;
  readonly scale: number;
}
const places = new WeakMap<BrowserWindow, Place>();

type Side = keyof Rectangle;
const SIDES: readonly Side[] = ["x", "y", "width", "height"];
/** These sides from the new one, the others as they were. */
const taking = (from: Rectangle, to: Rectangle, sides: readonly Side[]) =>
  sides.reduce((all, side) => ({ ...all, [side]: to[side] }), from);

function note(
  window: BrowserWindow,
  { chosen, asked }: Pick<Place, "chosen" | "asked">,
) {
  const got = window.getBounds();
  const { scaleFactor: scale } = screen.getDisplayMatching(got);
  const place = { chosen, asked, got, scale };
  places.set(window, place);
  return place;
}

/** A side that measures differently than before was changed by the person. */
function read(window: BrowserWindow): Place {
  const now = window.getBounds();
  const last = places.get(window) ?? note(window, { chosen: now, asked: now });
  const { scaleFactor } = screen.getDisplayMatching(now);
  // Another scale measures the same size differently.
  const sides = scaleFactor === last.scale ? SIDES : (["x", "y"] as const);
  const moved = sides.filter((side) => now[side] !== last.got[side]);
  return note(window, {
    chosen: taking(last.chosen, now, moved),
    asked: taking(last.asked, now, moved),
  });
}

/**
 * Where a popup window is. Anything that changes it starts from this.
 * `getBounds()` is what the window measures, so putting that back makes it
 * grow a little every time.
 */
export const placeOf = (window: BrowserWindow) => read(window).asked;

/** The place to save, also when this screen had no room for all of it. */
export const chosenFor = (window: BrowserWindow) => read(window).chosen;

export function putAt(window: BrowserWindow, next: Rectangle) {
  const { chosen, asked } = read(window);
  const sides = SIDES.filter((side) => next[side] !== asked[side]);
  if (!sides.length) return;
  window.setBounds(next);
  note(window, { chosen: taking(chosen, next, sides), asked: next });
}

/** It was opened here. Showing it the first time can still change its measure. */
export function openedAt(
  window: BrowserWindow,
  asked: Rectangle,
  chosen: Rectangle,
) {
  const place = note(window, { chosen, asked });
  window.once("show", () => note(window, places.get(window) ?? place));
}
