import { useCallback, useRef, useState, type CSSProperties } from "react";

/**
 * The width the resume pane needs for a complete Letter line at the readable
 * 75%: the 612 px page, the desk's padding and edge (50), the pane's padding
 * and edge (34) and room for the desk's scrollbar (14).
 */
const READING_DETAIL_MIN = 710;
/** The list beside it: never narrower than its rows can be read at. */
const READING_LIST_MIN = 240;
const READING_LIST_MAX = 352;
const READING_GAP = 16;

/**
 * Shortlisted's layout while resumes are read: the list narrows so the paper
 * gets the width (its own split, never the shared ratio), and where even a
 * narrowed list leaves less than the paper needs, the list takes the width
 * and the resume opens as a sheet over it. The page then shows complete
 * lines at fit width; zoom stays the person's choice.
 */
export function useReadingLayout() {
  const [width, setWidth] = useState<number | null>(null);
  const root = useRef<HTMLDivElement | null>(null);
  const getScroller = useCallback(
    () => root.current?.querySelector<HTMLElement>("[data-list-scroll-region]"),
    [],
  );
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((node: HTMLDivElement | null) => {
    root.current = node;
    observer.current?.disconnect();
    observer.current = null;
    if (!node) return;
    if (node.clientWidth > 0) setWidth(node.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    observer.current = new ResizeObserver(([entry]) => {
      const next = entry?.contentRect.width ?? 0;
      if (next > 0) setWidth(next);
    });
    observer.current.observe(node);
  }, []);
  const sheet =
    width !== null &&
    width < READING_LIST_MIN + READING_GAP + READING_DETAIL_MIN;
  const list =
    width === null
      ? READING_LIST_MAX
      : Math.min(
          READING_LIST_MAX,
          Math.max(READING_LIST_MIN, width - READING_GAP - READING_DETAIL_MIN),
        );
  return {
    getScroller,
    ref,
    sheet,
    measured: width !== null,
    columnsClassName: "split:grid-cols-[var(--reading-list)_minmax(0,1fr)]",
    // Snapped down to 8 px, so resizing the window settles in a few steps
    // and the snap never takes the paper below its minimum (992 px at
    // 1280x720: a 264 px list beside a 712 px pane).
    style: {
      "--reading-list": `${Math.max(
        READING_LIST_MIN,
        Math.floor(list / 8) * 8,
      )}px`,
    } as CSSProperties,
  };
}

/** Each tab's own name, which its rows' badges need not repeat. */
