import { useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";

/**
 * Small motion for things that change in place. Every animation here only
 * decorates content that is already rendered: opacity and transform on the
 * compositor, 120-180 ms, nothing waits for it, and none of it runs when the
 * person asks for reduced motion (the global CSS rule cannot reach the Web
 * Animations API, so it is checked here).
 */
export function prefersMotion(): boolean {
  return !(
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function" ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

const EASE_OUT = "cubic-bezier(0.2, 0, 0, 1)";
/** About one list pane of rows; the rest move off screen. */
const MAX_ANIMATED_ROWS = 12;

export function animateIn(
  element: Element | null | undefined,
  from: Keyframe,
  duration = 160,
): void {
  if (!element || typeof element.animate !== "function" || !prefersMotion())
    return;
  element.animate([from, { opacity: 1, transform: "none" }], {
    duration,
    easing: EASE_OUT,
  });
}

/** A screen that just replaced the previous one in the same box. */
export const ENTER_FROM_BELOW: Keyframe = {
  opacity: 0.55,
  transform: "translateY(6px)",
};

/**
 * Runs `animateIn` on the element whenever `key` changes after the first
 * render. The first render is the element's own entrance and is left alone.
 */
export function useEnterMotion(
  ref: RefObject<Element | null>,
  key: unknown,
  options: { from?: Keyframe; duration?: number } = {},
): void {
  const { from = ENTER_FROM_BELOW, duration = 160 } = options;
  const previousKey = useRef(key);
  useLayoutEffect(() => {
    if (Object.is(previousKey.current, key)) return;
    previousKey.current = key;
    animateIn(ref.current, from, duration);
  }, [duration, from, key, ref]);
}

/**
 * Detail panes swap cleanly at full crisp opacity (zero washed-out fade dip
 * or vertical jump). Kept exported for callers expecting the symbol.
 */
export const DETAIL_SWITCH_FROM: Keyframe = {
  opacity: 1,
  transform: "none",
};

export function useDetailSwitchMotion(
  ref: RefObject<Element | null>,
  id: unknown,
): void {
  // Intentional no-op: keep detail panes at full opacity across row switches
  // so the outgoing snapshot stays crisp until the incoming snapshot commits.
  void ref;
  void id;
}

/** How long the segmented thumb takes to glide to a new choice. */
const THUMB_GLIDE_MS = 160;
const latestGlide = new WeakMap<Element, Animation>();
/** The glide that holds a track's hand-off (`data-thumb-handoff`). */
const latestTrackGlide = new WeakMap<Element, Animation>();

/**
 * A segment's fill, outline or shadow already fading (its style was read
 * before the hand-off began) jumps to its end, so no second thumb lingers.
 */
function finishFillTransitions(segment: Element): void {
  if (typeof segment.getAnimations !== "function") return;
  for (const animation of segment.getAnimations()) {
    const property = (animation as Partial<CSSTransition>).transitionProperty;
    if (property !== undefined && property !== "color") animation.finish();
  }
}

/** Ends a segment's glide in the same frame: its thumb is not drawn again. */
function stopGlide(segment: Element): void {
  const glide = latestGlide.get(segment);
  if (!glide) return;
  latestGlide.delete(segment);
  segment.removeAttribute("data-thumb-glide");
  glide.cancel();
}

/**
 * The segmented control's thumb (or its tabs' underline) glides from the
 * segment chosen before to the one chosen now. The new segment draws its
 * thumb on ::before while `data-thumb-glide` is set (styles/globals.css);
 * that pseudo-element starts over the old segment (a translate and a
 * horizontal scale from the new one's box) and settles by transform alone.
 * The choice itself is already made; nothing waits for the glide.
 */
export function glideSegmentThumb(
  from: HTMLElement | null | undefined,
  to: HTMLElement | null | undefined,
): void {
  if (
    !from ||
    !to ||
    from === to ||
    typeof to.animate !== "function" ||
    !prefersMotion()
  )
    return;
  const track = to.parentElement;
  // The hand-off: while one thumb moves, no segment fades its own fill or
  // outline (only the words change colour), so the old choice's thumb is
  // gone in the frame the glide starts, and the new one's is whole in the
  // frame it ends. Set before anything below reads the layout, so the
  // choice's own class change never starts a fade.
  track?.setAttribute("data-thumb-handoff", "");
  let fromLeft = from.offsetLeft;
  let fromWidth = from.offsetWidth;
  const toWidth = to.offsetWidth;
  if (fromWidth <= 0 || toWidth <= 0) {
    if (track && !latestTrackGlide.has(track))
      track.removeAttribute("data-thumb-handoff");
    return;
  }
  // A choice made mid-glide picks the thumb up where it is now, so one
  // thumb moves on and no second one is ever drawn.
  const running = latestGlide.get(from);
  if (running && typeof DOMMatrixReadOnly === "function") {
    const now = getComputedStyle(from, "::before").transform;
    if (now && now !== "none") {
      const matrix = new DOMMatrixReadOnly(now);
      fromLeft += matrix.m41;
      fromWidth *= matrix.a;
    }
  }
  for (const segment of track?.children ?? []) {
    if (segment !== to) stopGlide(segment);
    finishFillTransitions(segment);
  }
  const dx = fromLeft - to.offsetLeft;
  to.setAttribute("data-thumb-glide", "");
  const glide = to.animate(
    [
      { transform: `translateX(${dx}px) scaleX(${fromWidth / toWidth})` },
      { transform: "none" },
    ],
    { duration: THUMB_GLIDE_MS, easing: EASE_OUT, pseudoElement: "::before" },
  );
  latestGlide.set(to, glide);
  if (track) latestTrackGlide.set(track, glide);
  const settle = () => {
    // A newer glide on the same segment owns the attribute now.
    if (latestGlide.get(to) !== glide) return;
    latestGlide.delete(to);
    to.removeAttribute("data-thumb-glide");
    if (!track || latestTrackGlide.get(track) !== glide) return;
    latestTrackGlide.delete(track);
    // The segment's own thumb is resolved (and painted whole) while the
    // hand-off still holds its fill still; only then do transitions return.
    void getComputedStyle(to).backgroundColor;
    track.removeAttribute("data-thumb-handoff");
  };
  glide.addEventListener?.("finish", settle);
  glide.addEventListener?.("cancel", settle);
}

/**
 * A toast that leaves on its own or by its × fades and lifts 2 px over
 * 120 ms, then goes; `done` runs at once when there is no motion.
 */
export function animateOut(
  element: Element | null | undefined,
  to: Keyframe,
  duration: number,
  done: () => void,
): void {
  if (!element || typeof element.animate !== "function" || !prefersMotion()) {
    done();
    return;
  }
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    done();
  };
  const exit = element.animate([{ opacity: 1, transform: "none" }, to], {
    duration,
    easing: EASE_OUT,
    fill: "forwards",
  });
  exit.addEventListener?.("finish", finish);
  exit.addEventListener?.("cancel", finish);
  // Never later than its own length: a window in the background can hold
  // animation frames back, and the toast must still go on time.
  window.setTimeout(finish, duration + 40);
}

/**
 * When one or a few rows leave a list (shortlisted, hidden, removed), the rows
 * that move up slide from their old slot into the new one; a row that comes
 * back (Undo) fades in and the rows under it slide down. Rows in these lists
 * share one height, so a move of `n` slots is `n * 100%` of the row's own
 * height and nothing is measured. A page, filter or sort change replaces the
 * list instead, and only fades it in.
 */
export function useListMoveMotion(
  listRef: RefObject<HTMLElement | null>,
  ids: readonly string[],
  maxChanged = 6,
): void {
  const previousIds = useRef(ids);
  useLayoutEffect(() => {
    const before = previousIds.current;
    if (before === ids) return;
    previousIds.current = ids;
    const list = listRef.current;
    if (!list || !prefersMotion()) return;
    const beforeIndex = new Map(before.map((id, index) => [id, index]));
    const afterIds = new Set(ids);
    const added = ids.filter((id) => !beforeIndex.has(id));
    const removed = before.filter((id) => !afterIds.has(id));
    if (added.length === 0 && removed.length === 0) return;
    if (added.length + removed.length > maxChanged) {
      animateIn(list, { opacity: 0.6 }, 140);
      return;
    }
    // Only the rows from the first change on move, and a screenful of those
    // is all anyone sees; animating all 50 promoted 50 layers and doubled
    // the frame that lands the decision.
    let firstChange = 0;
    while (
      firstChange < ids.length &&
      firstChange < before.length &&
      ids[firstChange] === before[firstChange]
    ) {
      firstChange += 1;
    }
    const lastAnimated = firstChange + MAX_ANIMATED_ROWS;
    const rowById = new Map<string, HTMLElement>();
    for (const element of list.querySelectorAll<HTMLElement>(
      "[data-collection-item-id]",
    )) {
      // The row is the list's own child that holds this item.
      let row: HTMLElement = element;
      while (row.parentElement && row.parentElement !== list) {
        row = row.parentElement;
      }
      const id = element.dataset.collectionItemId;
      if (id && row.parentElement === list) rowById.set(id, row);
    }
    ids.forEach((id, index) => {
      if (index < firstChange || index >= lastAnimated) return;
      const row = rowById.get(id);
      if (!row || typeof row.animate !== "function") return;
      const previous = beforeIndex.get(id);
      if (previous === undefined) {
        animateIn(row, { opacity: 0, transform: "scale(0.98)" }, 180);
        return;
      }
      const slots = previous - index;
      if (slots === 0) return;
      row.animate(
        [{ transform: `translateY(${slots * 100}%)` }, { transform: "none" }],
        { duration: 180, easing: EASE_OUT },
      );
    });
  }, [ids, listRef, maxChanged]);
}
