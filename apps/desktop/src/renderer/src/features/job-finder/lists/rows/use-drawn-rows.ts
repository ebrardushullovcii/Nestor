import type { VirtualItem } from "@tanstack/react-virtual";
import type { RefObject } from "react";
import {
  startTransition,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ListPaneProps, ListRefs } from "../list-pane-props";
import type { RowMotionState } from "./list-row-placement";
import { WHEEL_SUPPRESS_MS } from "../windowing/list-window-metrics";
import type { ExitingRow } from "../windowing/use-list-motion";
import { useExitingRows, useRowMotion } from "../windowing/use-list-motion";
import { useWindowTabStop } from "./use-list-row-focus";
import type { useListWindow } from "../windowing/use-list-window";

import type { KeptRouteVisibility } from "../../shared/layout/kept-route-visibility";
type WindowState<Row extends { id: number }> = ReturnType<
  typeof useListWindow<Row>
>;
export function useDrawnRows<Row extends { id: number }>(options: {
  props: ListPaneProps<Row>;
  refs: ListRefs;
  viewport: WindowState<Row>;
  rows: readonly Row[];
  listKey: string;
  visibility: KeptRouteVisibility;
  lastUserWheelAtRef: RefObject<number>;
}): {
  drawnWindowItems: VirtualItem[];
  exiting: readonly ExitingRow<Row>[];
  motion: ReadonlyMap<number, RowMotionState>;
} {
  const {
    props,
    refs: { listRef, scrollRef },
    viewport,
    rows,
    listKey,
    visibility,
    lastUserWheelAtRef,
  } = options;
  const {
    drawWindow,
    windowItems,
    visibleStart,
    visibleEnd,
    revealFirst,
    rowHeight,
    activeIndex,
    variableRowHeight,
  } = viewport;
  const visibleRangeRef = useRef({ start: visibleStart, end: visibleEnd });
  visibleRangeRef.current = { start: visibleStart, end: visibleEnd };
  // Where each drawn row sat, so a row that leaves fades out in its place.
  const drawnTops = useRef<ReadonlyMap<number, number>>(new Map());
  // Keep visible rows, ±1 neighbor, the active row, and already-mounted
  // overscan rows synchronous; when `rows` changes (e.g. `s`/`h` triage),
  // defer mounting newly entering far-offscreen overscan rows (>1 row outside
  // the viewport) until after paint so triage never pays a synchronous row
  // mount + layout for an invisible row. Pure scrolling already runs off
  // Frame 0 via `useFlushSync: false`, so it mounts in one pass.
  const mountedRowIdsRef = useRef<Set<number>>(new Set());
  const mountedListKeyRef = useRef(listKey);
  const mountedRowsRef = useRef<readonly Row[]>(rows);
  const [overscanTick, setOverscanTick] = useState(0);
  const consumedOverscanTickRef = useRef(0);
  const { drawnWindowItems, hasDeferredOverscan } = useMemo(() => {
    if (!drawWindow) {
      return { drawnWindowItems: windowItems, hasDeferredOverscan: false };
    }
    const mountedIds = mountedRowIdsRef.current;
    const sameList = mountedListKeyRef.current === listKey;
    const rowsChanged = mountedRowsRef.current !== rows;
    const isRefillRender = overscanTick !== consumedOverscanTickRef.current;
    const wheeling =
      performance.now() - lastUserWheelAtRef.current < WHEEL_SUPPRESS_MS;
    const canDeferOuter =
      typeof ResizeObserver !== "undefined" &&
      sameList &&
      rowsChanged &&
      !revealFirst &&
      !wheeling &&
      mountedIds.size > 0 &&
      !isRefillRender &&
      visibleEnd > visibleStart;
    if (!canDeferOuter) {
      return { drawnWindowItems: windowItems, hasDeferredOverscan: false };
    }
    const kept: typeof windowItems = [];
    let deferred = false;
    for (const item of windowItems) {
      const row = rows[item.index];
      if (!row) continue;
      const nearViewport =
        item.index >= visibleStart - 1 && item.index <= visibleEnd + 1;
      if (
        nearViewport ||
        item.index === activeIndex ||
        mountedIds.has(row.id)
      ) {
        kept.push(item);
      } else {
        deferred = true;
      }
    }
    return { drawnWindowItems: kept, hasDeferredOverscan: deferred };
  }, [
    drawWindow,
    windowItems,
    listKey,
    visibleStart,
    visibleEnd,
    rows,
    activeIndex,
    overscanTick,
    revealFirst,
  ]);

  const exiting = useExitingRows(rows, props.loading, drawWindow, listKey);
  const motion = useRowMotion({
    rows,
    loading: props.loading,
    windowed: drawWindow,
    drawnTops,
    visibleRange: visibleRangeRef,
    lastUserWheelAt: lastUserWheelAtRef,
    scrollRef,
    rowHeight,
    variableRowHeight,
    listKey,
  });
  const windowItemsRef = useRef(drawnWindowItems);
  windowItemsRef.current = drawnWindowItems;
  useLayoutEffect(() => {
    consumedOverscanTickRef.current = overscanTick;
    mountedListKeyRef.current = listKey;
    mountedRowsRef.current = rows;
    const nextMounted = new Set<number>();
    const nextTops = new Map<number, number>();
    if (drawWindow) {
      for (const item of windowItemsRef.current) {
        const row = rows[item.index];
        if (!row) continue;
        nextMounted.add(row.id);
        nextTops.set(row.id, item.start);
      }
    }
    mountedRowIdsRef.current = nextMounted;
    drawnTops.current = nextTops;
  }, [
    drawWindow,
    rows,
    visibleStart,
    visibleEnd,
    rowHeight,
    listKey,
    drawnWindowItems,
    overscanTick,
  ]);

  useWindowTabStop(listRef, viewport, drawnWindowItems, props.activeId);
  useEffect(() => {
    if (!hasDeferredOverscan || visibility.isHidden()) return undefined;
    let timer: number | undefined;
    const refill = () => {
      if (visibility.isHidden()) return;
      startTransition(() => setOverscanTick((n) => n + 1));
    };
    const frame = window.requestAnimationFrame(() => {
      timer = window.setTimeout(refill, 0);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [hasDeferredOverscan, visibility, rows, visibleStart, visibleEnd]);
  return { drawnWindowItems, exiting, motion };
}
