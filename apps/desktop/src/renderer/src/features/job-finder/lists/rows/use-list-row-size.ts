import { useLayoutEffect, useRef, useState } from "react";
import { useEffectWhileKeptRouteShown } from "../../shared/layout/kept-route-visibility";
import type { ListRefs } from "../list-pane-props";
import { isInHiddenKeptRoute } from "../list-route-visibility";

export function useListRowSize(
  initialRowHeight: number,
  windowed: boolean,
  scrollRef: ListRefs["scrollRef"],
) {
  // Rows share one height (each line is cut to one line), taken from the
  // tallest row drawn, so a denser list or a larger font still lines up. It
  // only grows until the window or text size changes. Taking it from the
  // first drawn row flipped it between a shorter and a taller row while
  // scrolling; each flip laid the list out again until React stopped the
  // loop (error #185), and rows taller than the measured one overlapped.
  const [rowHeight, setRowHeight] = useState(initialRowHeight);
  const measured = useRef(0);
  const lastEstimatedRowHeight = useRef(initialRowHeight);
  const lastMeasuredWidth = useRef(0);
  const [remeasureTick, remeasure] = useState(0);
  if (lastEstimatedRowHeight.current !== initialRowHeight) {
    lastEstimatedRowHeight.current = initialRowHeight;
    measured.current = 0;
    if (rowHeight !== initialRowHeight) setRowHeight(initialRowHeight);
  }
  useEffectWhileKeptRouteShown(() => {
    if (!windowed) return undefined;
    const reset = () => {
      measured.current = 0;
      remeasure((n) => n + 1);
    };
    window.addEventListener("resize", reset);
    // The list's own width changes without the window's too: the assistant
    // docks beside it, or a kept list is shown again at a new width. Rows
    // measured at another width would leave gaps (or overlap) at this one.
    const scroller = scrollRef.current;
    const observer =
      scroller && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver((entries) => {
            const next = Math.round(
              entries[0]?.contentRect.width ?? scroller.clientWidth,
            );
            if (next === 0) return;
            if (lastMeasuredWidth.current === 0) {
              lastMeasuredWidth.current = next;
              return;
            }
            if (next === lastMeasuredWidth.current) return;
            lastMeasuredWidth.current = next;
            reset();
          })
        : null;
    if (scroller) {
      const shownWidth = Math.round(scroller.clientWidth);
      if (
        shownWidth > 0 &&
        lastMeasuredWidth.current > 0 &&
        shownWidth !== lastMeasuredWidth.current
      ) {
        lastMeasuredWidth.current = shownWidth;
        reset();
      }
      observer?.observe(scroller);
    }
    return () => {
      window.removeEventListener("resize", reset);
      observer?.disconnect();
    };
  }, [windowed]);
  return { rowHeight, measured, remeasureTick, setRowHeight };
}
export function useMeasureUniformRows(options: {
  listRef: ListRefs["listRef"];
  size: ReturnType<typeof useListRowSize>;
  windowed: boolean;
  variableRowHeight: boolean;
  hasDrawnRows: boolean;
}) {
  const {
    listRef,
    size: { rowHeight, measured, remeasureTick, setRowHeight },
    windowed,
    variableRowHeight,
    hasDrawnRows,
  } = options;
  useLayoutEffect(() => {
    const list = listRef.current;
    if (
      !windowed ||
      variableRowHeight ||
      !hasDrawnRows ||
      measured.current > 0 ||
      isInHiddenKeptRoute(list)
    )
      return;
    let tallest = 0;
    for (const row of list?.children ?? [])
      if (
        row instanceof HTMLElement &&
        !row.hasAttribute("data-exiting") &&
        !row.hasAttribute("data-list-row-skeleton")
      )
        tallest = Math.max(tallest, row.offsetHeight);
    if (tallest <= measured.current) return;
    measured.current = tallest;
    if (tallest !== rowHeight) setRowHeight(tallest);
  }, [windowed, hasDrawnRows, remeasureTick, rowHeight]);
}
