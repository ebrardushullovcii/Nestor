import type { RefObject } from "react";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from "react";
import type { ListPaneProps, ListRefs } from "../list-pane-props";
import { isInHiddenKeptRoute } from "../list-route-visibility";
import type { ListRowTransitionHandler } from "../rows/list-row-transition";
import { listRowTransitions, moveRowFocus } from "../rows/list-row-transition";
import { WHEEL_SUPPRESS_MS } from "./list-window-metrics";
import type { useListWindow } from "./use-list-window";

import type { KeptRouteVisibility } from "../../shared/layout/kept-route-visibility";
type WindowState<Row extends { id: number }> = ReturnType<
  typeof useListWindow<Row>
>;
export function useListReveal<Row extends { id: number }>(options: {
  props: ListPaneProps<Row>;
  refs: ListRefs;
  viewport: WindowState<Row>;
  visibility: KeptRouteVisibility;
  windowed: boolean;
  stale: boolean;
  lastUserWheelAtRef: RefObject<number>;
}) {
  const {
    props,
    refs: { listRef, scrollRef },
    viewport,
    visibility,
    windowed,
    stale,
    lastUserWheelAtRef,
  } = options;
  const {
    rangeStart,
    revealFirst,
    heldRows,
    drawWindow,
    activeIndex,
    activeIndexRef,
    rowHeightRef,
    variableRowHeight,
    virtualizer,
    rowsRef,
  } = viewport;
  // Track programmatic scroll writes until the native scroll event lands so
  // rapid consecutive J/K jumps compute visibility from the latest scrollTop
  // without forcing a synchronous layout read on every key.
  const pendingScrollTopRef = useRef<number | null>(null);
  // A replacement page can open the same first job. The ordinary effect
  // only runs when the open ID changes, leaving a deeply scrolled list
  // beside details for an invisible job. Reset only on that replacement,
  // never while the previous rows are still drawn or on a live refresh.
  useLayoutEffect(() => {
    // Other layout updates can render before the native scroll event. Keep
    // drawing the top window until the virtualizer catches up.
    heldRows.current = stale || (revealFirst && rangeStart > 0);
    const scroller = scrollRef.current;
    if (!revealFirst || !scroller?.scrollTop) return;
    pendingScrollTopRef.current = 0;
    scroller.scrollTop = 0;
  }, [rangeStart, revealFirst, stale]);
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || !windowed) return undefined;
    const clearPending = () => {
      pendingScrollTopRef.current = null;
    };
    scroller.addEventListener("scroll", clearPending, { passive: true });
    return () => scroller.removeEventListener("scroll", clearPending);
  }, [windowed]);

  const drawWindowRef = useRef(drawWindow);
  drawWindowRef.current = drawWindow;

  const revealWindowIndex = useCallback(
    (index: number) => {
      if (index < 0) return;
      const scroller = scrollRef.current;
      if (index === 0 && scroller) {
        pendingScrollTopRef.current = 0;
        if (scroller.scrollTop !== 0) scroller.scrollTop = 0;
        return;
      }
      const viewHeight = virtualizer.scrollRect?.height ?? 0;
      if (variableRowHeight || !scroller || viewHeight <= 0) {
        virtualizer.scrollToIndex(index, { align: "auto" });
        return;
      }
      const size = rowHeightRef.current;
      const itemStart = index * size;
      const itemEnd = itemStart + size;
      const viewTop =
        pendingScrollTopRef.current ??
        virtualizer.scrollOffset ??
        scroller.scrollTop;
      if (itemStart >= viewTop && itemEnd <= viewTop + viewHeight) return;
      const maxScroll = Math.max(0, virtualizer.getTotalSize() - viewHeight);
      const target =
        itemEnd > viewTop + viewHeight ? itemEnd - viewHeight : itemStart;
      const clamped = Math.max(0, Math.min(maxScroll, target));
      if (Math.abs(clamped - viewTop) >= 0.5) {
        pendingScrollTopRef.current = clamped;
        scroller.scrollTop = clamped;
      }
    },
    [variableRowHeight, virtualizer],
  );

  useImperativeHandle(
    props.revealActiveRef,
    () => () => {
      const idx = activeIndexRef.current;
      if (idx < 0) return;
      if (drawWindowRef.current) {
        revealWindowIndex(idx);
        return;
      }
      const scroller = scrollRef.current;
      const activeRowId = rowsRef.current[idx]?.id;
      const row =
        activeRowId !== undefined
          ? listRef.current?.querySelector<HTMLElement>(
              `[data-list-row-id="${activeRowId}"]`,
            )
          : null;
      revealFlowRow(scroller, row);
    },
    [revealWindowIndex],
  );

  useRowTransitionScroll({
    listRef,
    rowsRef,
    drawWindowRef,
    visibility,
    revealWindowIndex,
  });

  // The open row stays in view in its list: when it opens (a click, J/K,
  // the next row after a move or an Undo), when it first arrives in a list
  // that opened with it already chosen, and when the list starts windowing.
  // Only the list scrolls, never the page around it, and a row already in
  // view does not move. A row the person scrolled away from is left alone
  // until it changes again.
  const activePresent = activeIndex >= 0;
  useEffect(() => {
    if (props.activeId === null || !activePresent || visibility.isHidden())
      return;
    // Never yank a person back to row 0 while they are actively wheel-scrolling
    // if background work (search/fit/daily run) swapped the open row.
    const focusInsideList =
      typeof document !== "undefined" &&
      document.activeElement instanceof Node &&
      Boolean(listRef.current?.contains(document.activeElement));
    if (
      !focusInsideList &&
      performance.now() - lastUserWheelAtRef.current < WHEEL_SUPPRESS_MS
    ) {
      return;
    }
    if (drawWindow) {
      revealWindowIndex(activeIndexRef.current);
      return;
    }
    const scroller = scrollRef.current;
    const row = listRef.current?.querySelector<HTMLElement>(
      `[data-list-row-id="${props.activeId}"]`,
    );
    revealFlowRow(scroller, row);
  }, [
    props.activeId,
    activePresent,
    revealWindowIndex,
    drawWindow,
    visibility,
  ]);
}

function revealFlowRow(
  scroller: HTMLDivElement | null,
  row: HTMLElement | null | undefined,
) {
  if (!scroller || !row) return;
  const box = scroller.getBoundingClientRect();
  const at = row.getBoundingClientRect();
  if (at.top < box.top) scroller.scrollTop -= box.top - at.top;
  else if (at.bottom > box.bottom)
    scroller.scrollTop += Math.min(at.bottom - box.bottom, at.top - box.top);
}

function useRowTransitionScroll<Row extends { id: number }>(options: {
  listRef: ListRefs["listRef"];
  rowsRef: RefObject<readonly Row[]>;
  drawWindowRef: RefObject<boolean>;
  visibility: KeptRouteVisibility;
  revealWindowIndex: (index: number) => void;
}) {
  const { listRef, rowsRef, drawWindowRef, visibility, revealWindowIndex } =
    options;
  useEffect(() => {
    const list = listRef.current;
    if (!list) return undefined;
    const handleTransition: ListRowTransitionHandler = (targetId, options) => {
      if (visibility.isHidden() || isInHiddenKeptRoute(list)) return;
      if (!options?.skipScroll && drawWindowRef.current) {
        revealWindowIndex(
          rowsRef.current.findIndex((row) => row.id === targetId),
        );
      }
      const focused = document.activeElement;
      if (!(focused instanceof HTMLElement) || !list.contains(focused)) return;
      const next = list.querySelector<HTMLElement>(
        `[data-list-row-id="${targetId}"]:not([data-exiting]) [aria-controls]`,
      );
      if (next && next !== focused) moveRowFocus(next, focused);
    };
    listRowTransitions.set(list, handleTransition);
    return () => {
      if (listRowTransitions.get(list) === handleTransition) {
        listRowTransitions.delete(list);
      }
    };
  }, [revealWindowIndex, visibility]);
}
