import { useLayoutEffect, useRef, useState } from "react";
import type { ListPaneProps, ListRefs } from "../list-pane-props";

/** Freeze background row reorders while actively wheel-scrolling, flushing once scroll pauses. */
const WHEEL_FREEZE_MS = 400;

function isPureRowAppend<Row extends { id: number }>(
  prev: readonly Row[],
  next: readonly Row[],
): boolean {
  return (
    next.length > prev.length && prev.every((row, i) => row.id === next[i]!.id)
  );
}
export function useRowsDuringWheel<Row extends { id: number }>(
  props: ListPaneProps<Row>,
  scrollRef: ListRefs["scrollRef"],
  windowed: boolean,
  stale: boolean,
) {
  const [held, setHeld] = useState({ stale, lists: 0 });
  if (held.stale !== stale)
    setHeld({ stale, lists: held.lists + (stale ? 0 : 1) });
  const listKey = `${props.listKey ?? props.label}#${held.lists}`;
  const lastUserWheelAtRef = useRef(-Infinity);
  const wheelingUntilRef = useRef(-Infinity);
  const wheelFlushTimerRef = useRef<number | null>(null);
  const hasDeferredRowsRef = useRef(false);
  const [, setWheelFlushTick] = useState(0);
  const frozenRowsRef = useRef({
    listKey,
    rows: props.rows,
    activeId: props.activeId,
    selection: props.selection,
  });
  // Defer background reorders while actively wheeling so rows under the cursor
  // never jump mid-scroll; appends, selection, clicks, and list switches flush immediately.
  const prevFrozen = frozenRowsRef.current;
  const freezeRows =
    windowed &&
    performance.now() < wheelingUntilRef.current &&
    prevFrozen.listKey === listKey &&
    prevFrozen.activeId === props.activeId &&
    prevFrozen.selection === props.selection &&
    prevFrozen.rows.length > 0 &&
    props.rows.length > 0 &&
    !props.loading &&
    prevFrozen.rows !== props.rows &&
    !isPureRowAppend(prevFrozen.rows, props.rows);
  const rows = freezeRows ? prevFrozen.rows : props.rows;
  useLayoutEffect(() => {
    hasDeferredRowsRef.current = freezeRows;
    if (!freezeRows) {
      frozenRowsRef.current = {
        listKey,
        rows: props.rows,
        activeId: props.activeId,
        selection: props.selection,
      };
    }
  }, [freezeRows, listKey, props.rows, props.activeId, props.selection]);
  const watchUserScroll = () => {
    const scroller = scrollRef.current;
    if (!scroller) return undefined;
    const onUserScroll = () => {
      const now = performance.now();
      lastUserWheelAtRef.current = now;
      if (!windowed) return;
      wheelingUntilRef.current = now + WHEEL_FREEZE_MS;
      if (wheelFlushTimerRef.current !== null) {
        window.clearTimeout(wheelFlushTimerRef.current);
      }
      wheelFlushTimerRef.current = window.setTimeout(() => {
        wheelFlushTimerRef.current = null;
        wheelingUntilRef.current = -Infinity;
        if (hasDeferredRowsRef.current) {
          hasDeferredRowsRef.current = false;
          setWheelFlushTick((n) => n + 1);
        }
      }, WHEEL_FREEZE_MS);
    };
    scroller.addEventListener("wheel", onUserScroll, { passive: true });
    scroller.addEventListener("touchmove", onUserScroll, { passive: true });
    return () => {
      scroller.removeEventListener("wheel", onUserScroll);
      scroller.removeEventListener("touchmove", onUserScroll);
      wheelingUntilRef.current = -Infinity;
      if (wheelFlushTimerRef.current !== null) {
        window.clearTimeout(wheelFlushTimerRef.current);
        wheelFlushTimerRef.current = null;
      }
    };
  };
  return { rows, listKey, lastUserWheelAtRef, watchUserScroll };
}
