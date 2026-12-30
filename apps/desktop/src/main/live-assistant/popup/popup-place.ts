import type { LiveResizeEdge } from "@nestor/contracts";
import {
  screen,
  type Rectangle,
  type Size,
  type BrowserWindow,
  type Point,
} from "electron";

/** The detached strip: its border, a grip and its six buttons. */
export const STRIP = { width: 46, height: 304 };

/** The whole of it on this screen, smaller where that has no room. */
function inside(bounds: Rectangle, area: Rectangle): Rectangle {
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  return {
    width,
    height,
    x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
  };
}

const touches = (it: Rectangle, b: Rectangle) =>
  it.x < b.x + b.width &&
  it.x + it.width > b.x &&
  it.y < b.y + b.height &&
  it.y + it.height > b.y;

/** All of it on the screen it is on. Null when that screen is gone. */
function backInView(saved: Rectangle): Rectangle | null {
  if (!screen.getAllDisplays().some(({ bounds }) => touches(saved, bounds)))
    return null;
  return inside(saved, screen.getDisplayMatching(saved).workArea);
}

/** Where it was, all of it in view again. Top right when that screen is gone. */
export function liveBounds(saved: Rectangle | null): Rectangle {
  const kept = saved && backInView(saved);
  if (kept) return kept;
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

/** Further out than the shortcut bar, where it would cover that and has the room. */
export function clearOfBar(it: Rectangle, bar: Rectangle | undefined) {
  if (!bar || !touches(it, bar)) return it;
  const area = screen.getDisplayMatching(it).workArea;
  const free = [bar.x - it.width - 12, bar.x + bar.width + 12].find(
    (x) => x >= area.x && x + it.width <= area.x + area.width,
  );
  return free === undefined ? it : { ...it, x: free };
}

function resizedBounds(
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

/**
 * The shortcut bar: where the person left it, else beside the popup and clear
 * of the strip, whether that is detached now or later. With no room there, at
 * the screen's edge away from the popup.
 */
export function barBounds(
  size: Size,
  saved: Rectangle | null,
  { popup, strip }: { popup: Rectangle; strip: Rectangle | undefined },
): Rectangle {
  const kept = saved && backInView({ ...saved, ...size });
  if (kept) return kept;
  for (const clear of [strip, besideBounds(popup, STRIP), popup]) {
    const free = clear && besideBounds(popup, size, clear);
    if (free) return free;
  }
  const { workArea: area } = screen.getDisplayMatching(popup);
  const onRight = popup.x + popup.width / 2 > area.x + area.width / 2;
  const x = onRight ? area.x : area.x + area.width - size.width;
  return inside({ ...size, x, y: popup.y }, area);
}

/** Another size where it is, and still on the screen. */
export function resizeAt(window: BrowserWindow, size: Size) {
  const next = { ...placeOf(window), ...size };
  putAt(window, inside(next, screen.getDisplayMatching(next).workArea));
}

interface Place {
  /** What the person chose. On a smaller screen the window can't have all of it. */
  readonly chosen: Rectangle;
  /** Where it was put, by the app or by the person. */
  readonly asked: Rectangle;
  /** Where the window said it is after that. */
  readonly got: Point;
  /** The screens at that time. */
  readonly screens: string;
}
const places = new WeakMap<BrowserWindow, Place>();

const screensNow = () =>
  JSON.stringify(
    screen.getAllDisplays().map(({ id, workArea }) => [id, workArea]),
  );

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
  const place = { chosen, asked, got, screens: screensNow() };
  places.set(window, place);
  return place;
}

/** The sides that differ are what the person wants from now on. */
function change(window: BrowserWindow, next: Rectangle) {
  const { chosen, asked } = read(window);
  const sides = SIDES.filter((side) => next[side] !== asked[side]);
  note(window, { chosen: taking(chosen, next, sides), asked: next });
}

/**
 * The person drags a window without telling us, so its position is read back.
 * Its size never is: at 125 or 150 % a window measures a few pixels more than
 * it was asked to be, and again another pixel after a move.
 */
function read(window: BrowserWindow): Place {
  const now = window.getBounds();
  const last = places.get(window) ?? note(window, { chosen: now, asked: now });
  // It fills the screen for now. That is no place to come back to.
  if (window.isMaximized()) return last;
  const moved = (["x", "y"] as const).filter(
    (side) => now[side] !== last.got[side],
  );
  return note(window, {
    // With other screens than before, the system moved it.
    chosen:
      last.screens === screensNow()
        ? taking(last.chosen, now, moved)
        : last.chosen,
    asked: taking(last.asked, now, moved),
  });
}

/** Where a popup window is. Anything that changes it starts from this. */
export const placeOf = (window: BrowserWindow) => read(window).asked;

/** The place to save, also when this screen had no room for all of it. */
export const chosenFor = (window: BrowserWindow) => read(window).chosen;

export function putAt(window: BrowserWindow, next: Rectangle) {
  const now = placeOf(window);
  if (SIDES.every((side) => next[side] === now[side])) return;
  window.setBounds(next);
  change(window, next);
}

/** The screens changed: the whole window is on one again. What was chosen stays. */
function refit(window: BrowserWindow) {
  const { chosen, asked } = read(window);
  const next = inside(asked, screen.getDisplayMatching(asked).workArea);
  if (SIDES.every((side) => next[side] === asked[side])) return;
  window.setBounds(next);
  note(window, { chosen, asked: next });
}

/** At its own border the system resizes it. What it grew by there counts. */
function followBorder(window: BrowserWindow) {
  let start: { asked: Rectangle; measured: Rectangle } | undefined;
  function grown() {
    // With other screens, it was the system.
    if (!start || places.get(window)?.screens !== screensNow()) return;
    const { asked, measured } = start;
    const now = window.getBounds();
    change(window, {
      ...placeOf(window),
      width: asked.width + now.width - measured.width,
      height: asked.height + now.height - measured.height,
    });
  }
  // Only sent when the person does it.
  window.on("will-resize", () => {
    start ??= { asked: placeOf(window), measured: window.getBounds() };
  });
  window.on("resize", grown);
  window.on("resized", () => {
    grown();
    start = undefined;
  });
}

/** The system moves its windows first. */
const SETTLED_MS = 500;
/** Also a new one: a drag onto it is the person's, once the screens are known. */
function followScreens(window: BrowserWindow) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const changed = () => {
    clearTimeout(timer);
    timer = setTimeout(() => refit(window), SETTLED_MS);
  };
  screen.on("display-added", changed);
  screen.on("display-metrics-changed", changed);
  screen.on("display-removed", changed);
  window.once("closed", () => {
    clearTimeout(timer);
    screen.off("display-added", changed);
    screen.off("display-metrics-changed", changed);
    screen.off("display-removed", changed);
  });
}

/** It was opened here. The system can still correct that when it is first shown. */
export function openedAt(
  window: BrowserWindow,
  asked: Rectangle,
  chosen: Rectangle,
) {
  const place = note(window, { chosen, asked });
  window.once("show", () => {
    note(window, places.get(window) ?? place);
    followBorder(window);
  });
  followScreens(window);
}

interface Drag {
  origin: Point;
  /** Where the window goes with the pointer this far from there. */
  to: (dx: number, dy: number) => Rectangle;
}
const drags = new WeakMap<BrowserWindow, Drag>();

// Both the cursor and window bounds are in Electron's screen DIPs. The
// renderer can request a drag only for itself and never supplies coordinates.
function drag(window: BrowserWindow, step: Drag["to"] | "move" | "end") {
  const held = drags.get(window);
  if (step === "end" || !window.isVisible()) drags.delete(window);
  if (!window.isVisible()) return;
  const cursor = screen.getCursorScreenPoint();
  if (typeof step === "function")
    drags.set(window, { origin: cursor, to: step });
  else if (held)
    putAt(window, held.to(cursor.x - held.origin.x, cursor.y - held.origin.y));
}

/** How small the page's grips can make it. Without a border Electron forgets that. */
const minimums = new WeakMap<BrowserWindow, Size>();
export const resizable = (window: BrowserWindow, minimum: Size) =>
  minimums.set(window, minimum);

export function resizePopup(
  window: BrowserWindow,
  action: LiveResizeEdge | "move" | "end",
) {
  if (process.platform !== "win32" && process.platform !== "darwin") return;
  const minimum = minimums.get(window);
  if (!minimum) return;
  if (action === "move" || action === "end") return drag(window, action);
  const bounds = placeOf(window);
  drag(window, (dx, dy) => resizedBounds(bounds, action, { dx, dy, minimum }));
}

/** Not by the system: over what that drags, the page can't show a cursor. */
export function movePopup(
  window: BrowserWindow,
  step: "start" | "move" | "end",
) {
  if (step !== "start") return drag(window, step);
  const bounds = placeOf(window);
  drag(window, (dx, dy) => ({
    ...bounds,
    x: bounds.x + dx,
    y: bounds.y + dy,
  }));
}
