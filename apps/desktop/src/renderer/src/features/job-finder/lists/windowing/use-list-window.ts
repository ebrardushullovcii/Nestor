import {
  defaultRangeExtractor,
  useVirtualizer,
  type Range,
} from "@tanstack/react-virtual";
import type { RefObject } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { ListPaneProps, ListRefs } from "../list-pane-props";
import { isInHiddenKeptRoute } from "../list-route-visibility";
import { OVERSCAN, ROW_HEIGHT } from "./list-window-metrics";
import { useListRowSize, useMeasureUniformRows } from "../rows/use-list-row-size";

import type { KeptRouteVisibility } from "../../shared/layout/kept-route-visibility";
type ListWindowOptions<Row extends { id: number }> = ListRefs & {
  props: ListPaneProps<Row>;
  rows: readonly Row[];
  visibility: KeptRouteVisibility;
  windowed: boolean;
  stale: boolean;
};
export function useListWindow<Row extends { id: number }>(
  options: ListWindowOptions<Row>,
) {
  const { props, listRef, scrollRef, rows, visibility, windowed, stale } =
    options;
  const initialRowHeight = props.estimatedRowHeight ?? ROW_HEIGHT;
  const variableRowHeight = Boolean(props.variableRowHeight);
  const size = useListRowSize(initialRowHeight, windowed, scrollRef);
  const { rowHeight, remeasureTick } = size;
  const hasRows = rows.length > 0;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const rowHeightRef = useRef(rowHeight);
  rowHeightRef.current = rowHeight;
  const activeIndex =
    props.activeId === null
      ? -1
      : rows.findIndex((row) => row.id === props.activeId);
  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;
  // Whether keyboard focus is on a row of this list (set by the list's own
  // focus and blur handlers). The open row is kept drawn outside the window
  // only while it is.
  const rowFocused = useRef(false);
  const getScrollElement = useMemo(() => () => scrollRef.current, []);
  const estimateSize = useMemo(() => () => rowHeightRef.current, []);
  // Include `rows` in `getItemKey` so TanStack Virtual's `getMeasurements`
  // memo recomputes index->key offsets from `itemSizeCache` whenever Search/Fit
  // re-orders rows without changing `rows.length` (preventing a 1-line row
  // moved into a 2-line row's old index from inheriting a stale 20px gap).
  const getItemKey = useMemo(
    () => (index: number) => rows[index]?.id ?? index,
    [rows],
  );
  const heldRows = useRef(stale);
  const revealFirst = heldRows.current && !stale && activeIndex === 0;
  const rangeExtractor = useMemo(
    () => (range: Range) => {
      // The scroll event follows the paint that replaces the held rows.
      // Draw a full first viewport now, even if the last query was scrolled
      // so far down that its old window contains none of these rows.
      if (revealFirst && range.startIndex > 0)
        return defaultRangeExtractor({
          ...range,
          startIndex: 0,
          endIndex: range.endIndex - range.startIndex,
        });
      const indexes = defaultRangeExtractor(range);
      const currentActive = activeIndexRef.current;
      if (currentActive < 0 || indexes.includes(currentActive)) return indexes;
      // The open row stays drawn outside the window only while it holds
      // keyboard focus (J/K, X and Tab carry on from it). Otherwise a row
      // drawn far from the window left a blank stretch of unrendered list
      // between it and the drawn rows (936px on a 5,400-job list), and kept
      // an invisible row laid out on every scroll frame.
      if (!rowFocused.current) return indexes;
      return [...indexes, currentActive].sort((a, b) => a - b);
    },
    [revealFirst],
  );
  const measureVariableElement = useVariableRowMeasurement(
    variableRowHeight,
    rowHeightRef,
  );
  const virtualizer = useVirtualizer({
    enabled: windowed,
    count: windowed ? rows.length : 0,
    getScrollElement,
    estimateSize,
    getItemKey,
    ...(measureVariableElement
      ? {
          measureElement: measureVariableElement,
          useAnimationFrameWithResizeObserver: false,
        }
      : {}),
    overscan: OVERSCAN,
    // Avoid synchronous ReactDOM.flushSync inside native scroll events:
    // overscan (6 rows) and rangeExtractor already keep the active row mounted
    // before the scroll lands, so off-screen overscan churn never blocks the
    // keydown/scroll paint frame.
    useFlushSync: false,
    // The open row is always drawn, so it keeps focus and its key handling
    // when the person scrolls away from it.
    rangeExtractor,
  });
  // A scroll box with no height has no layout to window by (a test's DOM):
  // every row is drawn, as an unwindowed list does.
  const drawWindow = windowed && virtualizer.scrollRect?.height !== 0;
  const windowItems = virtualizer.getVirtualItems();
  const hasDrawnRows = drawWindow ? windowItems.length > 0 : hasRows;
  const lastVirtualRowHeight = useRef(rowHeight);
  const lastRemeasureTick = useRef(remeasureTick);
  useLayoutEffect(() => {
    if (!windowed) return;
    if (variableRowHeight) {
      const widthChanged = lastRemeasureTick.current !== remeasureTick;
      lastRemeasureTick.current = remeasureTick;
      const remeasureMounted = (clearStaleCache: boolean) => {
        if (visibility.isHidden()) return;
        const list = listRef.current;
        if (!list || isInHiddenKeptRoute(list)) return;
        // A list just sent somewhere has not had its scroll event yet, and
        // measuring corrects from the last known place: it went back there.
        const scroller = scrollRef.current;
        if (scroller && virtualizer.scrollOffset !== null)
          virtualizer.scrollOffset = scroller.scrollTop;
        if (clearStaleCache) {
          virtualizer.measure();
          virtualizer.getVirtualItems();
        }
        for (const child of list.children) {
          if (!(child instanceof HTMLElement)) continue;
          const idx = Number(child.getAttribute("data-index"));
          // Unrounded, as the resize observer reports it: half a pixel a row
          // moved the lower rows a few pixels when its reading came in.
          const h = child.getBoundingClientRect().height;
          if (Number.isInteger(idx) && idx >= 0 && h > 0)
            virtualizer.resizeItem(idx, h);
        }
      };
      remeasureMounted(widthChanged);
      return visibility.subscribe(() => remeasureMounted(false));
    }
    if (lastVirtualRowHeight.current === rowHeight) return;
    lastVirtualRowHeight.current = rowHeight;
    virtualizer.measure();
    return undefined;
  }, [
    rowHeight,
    remeasureTick,
    variableRowHeight,
    virtualizer,
    windowed,
    visibility,
    rows,
    // The first rows are drawn a commit after they arrive: measured then,
    // before they are painted, they never settle by a few pixels in view.
    hasDrawnRows,
  ]);
  useMeasureUniformRows({
    listRef,
    size,
    windowed,
    variableRowHeight,
    hasDrawnRows,
  });
  const rangeStart = virtualizer.range?.startIndex ?? 0;
  const visibleStart = revealFirst ? 0 : rangeStart;
  const visibleEnd =
    (virtualizer.range?.endIndex ?? -1) + 1 - (revealFirst ? rangeStart : 0);
  useEffect(() => {
    props.onVisibleRows?.(
      drawWindow ? rows.slice(visibleStart, visibleEnd) : rows,
    );
  }, [props.onVisibleRows, drawWindow, rows, visibleStart, visibleEnd]);

  return {
    virtualizer,
    rowHeight,
    variableRowHeight,
    rowHeightRef,
    rowsRef,
    activeIndex,
    activeIndexRef,
    rowFocused,
    drawWindow,
    windowItems,
    visibleStart,
    visibleEnd,
    rangeStart,
    heldRows,
    revealFirst,
  };
}

function useVariableRowMeasurement(
  variableRowHeight: boolean,
  rowHeightRef: RefObject<number>,
) {
  return useMemo(
    () =>
      variableRowHeight
        ? (element: Element, entry: ResizeObserverEntry | undefined) => {
            if (isInHiddenKeptRoute(element)) return rowHeightRef.current;
            const block = entry?.borderBoxSize?.[0]?.blockSize;
            const h =
              block && block > 0
                ? block
                : element.getBoundingClientRect().height;
            return h > 0 ? h : rowHeightRef.current;
          }
        : undefined,
    [variableRowHeight],
  );
}
