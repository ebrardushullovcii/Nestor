import {
  screen,
  type BrowserWindow,
  type Point,
  type Rectangle,
} from "electron";
import { inside } from "./popup-bounds";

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
