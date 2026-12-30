import { useCallback, useRef, useState } from "react";

export function useFindScreenWidth() {
  // The screen's width decides where the search's status line goes: in the
  // card under its choices (narrow), or beside the tabs (from the card's
  // one-row width, 48rem).
  const [statusBesideTabs, setStatusBesideTabs] = useState(false);
  const screen = useRef<HTMLDivElement | null>(null);
  const getScroller = useCallback(
    () =>
      screen.current?.querySelector<HTMLElement>("[data-list-scroll-region]"),
    [],
  );
  const screenObserver = useRef<ResizeObserver | null>(null);
  const screenRef = useCallback((node: HTMLDivElement | null) => {
    screen.current = node;
    screenObserver.current?.disconnect();
    screenObserver.current = null;
    if (!node) return;
    setStatusBesideTabs(node.clientWidth >= 960);
    if (typeof ResizeObserver === "undefined") return;
    screenObserver.current = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0;
      if (width > 0) setStatusBesideTabs(width >= 960);
    });
    screenObserver.current.observe(node);
  }, []);
  return { statusBesideTabs, screen, getScroller, screenRef };
}
