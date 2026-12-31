import { useCallback, useRef } from "react";

export function useFindScreenWidth() {
  const screen = useRef<HTMLDivElement | null>(null);
  const getScroller = useCallback(
    () =>
      screen.current?.querySelector<HTMLElement>("[data-list-scroll-region]"),
    [],
  );
  return { screen, getScroller, screenRef: screen };
}
