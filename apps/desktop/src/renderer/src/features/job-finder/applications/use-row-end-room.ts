import { useCallback, useRef, useState } from "react";
import { flushSync } from "react-dom";

/** Kept clear after the item, so its focus ring is not cut at the row's edge. */
const FOCUS_RING_PX = 4;

/**
 * Whether one more item fits at the end of a row of chips, measured instead
 * of assumed from a window width: how full the row is depends on which chips
 * it shows, not only on how wide it is.
 *
 * The slot is the row's last flex item and takes whatever the row's last
 * line has left over. It needs `flex-1 min-w-0`, a fixed height, the row's
 * gap cancelled with a negative margin (so it never starts a line of its
 * own) and `overflow-x-clip`. The item is rendered inside it while it fits.
 * When it does not, the caller offers the item somewhere else and leaves the
 * slot empty; the item's last measured width tells when there is room again.
 * The slot's own size never depends on the item, so the answer cannot flip
 * back and forth, and the row never wraps or grows for an item without room.
 *
 * `itemKey` names what the item shows (its label and count). When that
 * changes while the item is away, it is put back once to be measured again.
 */
export function useRowEndRoom(itemKey: string | number = "") {
  const [fits, setFits] = useState(true);
  const [measuredKey, setMeasuredKey] = useState(itemKey);
  if (measuredKey !== itemKey) {
    setMeasuredKey(itemKey);
    setFits(true);
  }
  const slot = useRef<HTMLElement | null>(null);
  const item = useRef<HTMLElement | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const needed = useRef(0);
  const measure = useCallback(() => {
    const el = slot.current;
    // A hidden kept route has no box and keeps the last answer, so coming
    // back never shifts the row a frame late.
    if (!el || el.getClientRects().length === 0) return;
    if (item.current)
      needed.current = item.current.getBoundingClientRect().width;
    setFits(el.getBoundingClientRect().width >= needed.current + FOCUS_RING_PX);
  }, []);
  // Callback refs: the row first mounts after the list loads, and the item
  // comes and goes with the answer. Both are read before the next paint.
  const slotRef = useCallback(
    (el: HTMLElement | null) => {
      observer.current?.disconnect();
      observer.current = null;
      slot.current = el;
      if (!el) return;
      // Answered before this frame is painted, so a row that just got
      // narrower never shows the item cut off, however busy the app is.
      observer.current = new ResizeObserver(() => flushSync(measure));
      observer.current.observe(el);
      if (item.current) observer.current.observe(item.current);
      measure();
    },
    [measure],
  );
  const itemRef = useCallback(
    (el: HTMLElement | null) => {
      if (item.current) observer.current?.unobserve(item.current);
      item.current = el;
      if (!el) return;
      observer.current?.observe(el);
      measure();
    },
    [measure],
  );
  return { fits, slotRef, itemRef };
}
