import type { RefObject } from "react";
import { useLayoutEffect, useRef } from "react";
import type { ListPaneProps, ListRefs } from "../list-pane-props";
import { isInHiddenKeptRoute } from "../list-route-visibility";
import { WHEEL_SUPPRESS_MS } from "./list-window-metrics";
import type { useListWindow } from "./use-list-window";

type WindowState<Row extends { id: number }> = ReturnType<
  typeof useListWindow<Row>
>;
export function useListAnchor<Row extends { id: number }>(options: {
  props: ListPaneProps<Row>;
  refs: ListRefs;
  viewport: WindowState<Row>;
  rows: readonly Row[];
  listKey: string;
  lastUserWheelAtRef: RefObject<number>;
}) {
  const {
    props,
    refs: { listRef, scrollRef },
    viewport,
    rows,
    listKey,
    lastUserWheelAtRef,
  } = options;
  const { activeIndex, rowHeight, drawWindow, variableRowHeight, virtualizer } =
    viewport;
  // Rows re-sorting around the open one (a live fit re-check moves scores,
  // a search adds jobs above it) keep the open row where the person sees
  // it: the list scrolls by however far the row moved. A row already out of
  // view, a new list and the person's own scrolling are left alone. The order
  // itself stays live, so the list never shows a stale sort.
  const anchor = useRef<{
    id: number;
    index: number;
    offset: number;
    listKey: string;
  } | null>(null);
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const id = props.activeId;
    if (!scroller || id === null) {
      anchor.current = null;
      return;
    }
    if (isInHiddenKeptRoute(scroller)) return;
    let offset: number;
    let height: number;
    // Windowed lists know every row's exact offset from its index and shared
    // rowHeight — no synchronous getBoundingClientRect() layout thrash needed.
    if (drawWindow) {
      if (activeIndex < 0) {
        anchor.current = null;
        return;
      }
      if (variableRowHeight) {
        const item = virtualizer
          .getVirtualItems()
          .find((entry) => entry.index === activeIndex);
        if (!item) {
          anchor.current = null;
          return;
        }
        offset = item.start;
        height = item.size;
      } else {
        offset = activeIndex * rowHeight;
        height = rowHeight;
      }
    } else {
      const row = listRef.current?.querySelector<HTMLElement>(
        `[data-list-row-id="${id}"]:not([data-exiting])`,
      );
      if (!row) {
        anchor.current = null;
        return;
      }
      offset =
        row.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top +
        scroller.scrollTop;
      height = row.offsetHeight;
    }
    const before = anchor.current;
    anchor.current = { id, index: activeIndex, offset, listKey };
    // Only adjust scrollTop when rows were actually inserted/removed/reordered
    // above the open row (`before.index !== activeIndex`). Ignoring same-index
    // offset updates prevents variable-row-height re-measurement of row 0 from
    // yanking scrollTop > 0 and slicing the top row in half on job switches.
    if (
      !before ||
      before.id !== id ||
      before.index === activeIndex ||
      before.listKey !== listKey ||
      before.offset === offset ||
      performance.now() - lastUserWheelAtRef.current < WHEEL_SUPPRESS_MS
    )
      return;
    const shownAt = before.offset - scroller.scrollTop;
    if (shownAt + height <= 0 || shownAt >= scroller.clientHeight) return;
    scroller.scrollTop += offset - before.offset;
  }, [
    rows,
    props.activeId,
    rowHeight,
    drawWindow,
    activeIndex,
    listKey,
    variableRowHeight,
    virtualizer,
  ]);
}
