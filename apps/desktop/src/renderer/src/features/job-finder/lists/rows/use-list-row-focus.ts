import type { RefObject } from "react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useEffectWhileKeptRouteShown } from "../../shared/layout/kept-route-visibility";
import type { ListRefs } from "../list-pane-props";
import { isInHiddenKeptRoute } from "../list-route-visibility";
import { OVERSCAN } from "../windowing/list-window-metrics";
import type { useListWindow } from "../windowing/use-list-window";

import type { VirtualItem } from "@tanstack/react-virtual";
import type { KeptRouteVisibility } from "../../shared/layout/kept-route-visibility";
export function useWindowTabStop(
  listRef: ListRefs["listRef"],
  viewport: Pick<
    ReturnType<typeof useListWindow>,
    "drawWindow" | "visibleStart" | "visibleEnd"
  >,
  drawnWindowItems: VirtualItem[],
  activeId: number | null,
) {
  const { drawWindow, visibleStart, visibleEnd } = viewport;
  // The open row kept drawn for keyboard focus outside the window is marked,
  // so it never reads as a drawn neighbour of the window's rows. When the
  // open row is not drawn at all, the first drawn row takes the list's one
  // Tab stop, so Tab still reaches the list.
  const tabStopFallback = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const windowStart = Math.max(0, visibleStart - OVERSCAN);
    const windowEnd = visibleEnd + OVERSCAN;
    for (const child of list.children) {
      if (!(child instanceof HTMLElement)) continue;
      const index = Number(child.getAttribute("data-index"));
      const offWindow =
        drawWindow &&
        Number.isInteger(index) &&
        child.hasAttribute("data-index") &&
        (index < windowStart || index >= windowEnd);
      if (offWindow) child.setAttribute("data-pinned-offscreen", "");
      else if (child.hasAttribute("data-pinned-offscreen"))
        child.removeAttribute("data-pinned-offscreen");
    }
    const fallback = tabStopFallback.current;
    const stops = [
      ...list.querySelectorAll<HTMLElement>(
        "[data-list-row-id]:not([data-exiting]) [aria-controls][tabindex='0']",
      ),
    ];
    if (stops.some((stop) => stop !== fallback)) {
      // The open row is drawn again and owns the Tab stop.
      if (fallback?.isConnected && fallback !== document.activeElement)
        fallback.setAttribute("tabindex", "-1");
      tabStopFallback.current = null;
      return;
    }
    if (stops.length > 0) return;
    const first = list.querySelector<HTMLElement>(
      "[data-list-row-id]:not([data-exiting]):not([data-pinned-offscreen]) [aria-controls]",
    );
    if (!first) return;
    first.setAttribute("tabindex", "0");
    tabStopFallback.current = first;
  }, [drawWindow, drawnWindowItems, visibleStart, visibleEnd, activeId]);
}
export function useListRowFocus(
  listRef: ListRefs["listRef"],
  activeId: number | null,
  rowFocused: RefObject<boolean>,
  visibility: KeptRouteVisibility,
) {
  // A sidebar click takes focus before the kept route becomes inert. Remember
  // whether it came from a row, leaving editors, dialogs and toolbars alone.
  const returnToRow = useRef(false);
  useEffectWhileKeptRouteShown(() => {
    const focused = document.activeElement;
    if (
      returnToRow.current &&
      (focused === document.body ||
        focused?.closest("[data-job-finder-sidebar]"))
    ) {
      listRef.current
        ?.querySelector<HTMLElement>(
          "[data-list-row-id]:not([data-exiting]) [aria-controls][tabindex='0']",
        )
        ?.focus({ preventScroll: true });
    }
    const trackFocus = (event: FocusEvent) => {
      const target = event.target;
      if (
        !(target instanceof Element) ||
        target.closest("[data-job-finder-sidebar]")
      )
        return;
      returnToRow.current = Boolean(
        listRef.current?.contains(target) &&
        target.closest("[data-list-row-id]"),
      );
    };
    document.addEventListener("focusin", trackFocus);
    return () => document.removeEventListener("focusin", trackFocus);
  }, []);

  // Keyboard focus follows the open row while it is in the list: J/K (or
  // the next row opening after the open one left) move focus with it, so X
  // ticks the row the person sees open and Tab goes on from there, not from
  // the row first clicked. Focus elsewhere (the details, a field, the
  // toolbar) is left alone. Running in a passive effect avoids forcing a
  // synchronous full-document style/layout flush inside the keydown handler
  // when a cached detail pane commits in the same frame.
  useEffect(() => {
    const list = listRef.current;
    if (
      !list ||
      activeId === null ||
      visibility.isHidden() ||
      isInHiddenKeptRoute(list)
    )
      return;
    const focused = document.activeElement;
    const inList = focused instanceof HTMLElement && list.contains(focused);
    if (
      inList &&
      focused.hasAttribute("aria-controls") &&
      focused
        .closest("[data-list-row-id]")
        ?.getAttribute("data-list-row-id") === String(activeId)
    ) {
      return;
    }
    // A focused row that left the list drops focus to the page.
    const dropped =
      (focused === null || focused === document.body) && rowFocused.current;
    if (!inList && !dropped) return;
    const row = list.querySelector<HTMLElement>(
      `[data-list-row-id="${activeId}"]:not([data-exiting]) [aria-controls]`,
    );
    if (row && row !== focused) row.focus({ preventScroll: true });
  }, [activeId, visibility]);
}
export function useListBarFocus() {
  // A bulk action (or Clear, or Done) takes away the button that had focus.
  // Focus then goes to the open row, where J/K and X carry on, instead of
  // falling to the page.
  const sectionRef = useRef<HTMLElement>(null);
  const barFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const was = barFocus.current;
    if (!was || (was.isConnected && !was.matches(":disabled"))) return;
    barFocus.current = null;
    const section = sectionRef.current;
    if (isInHiddenKeptRoute(section)) return;
    const focused = document.activeElement;
    if (focused && focused !== document.body && focused !== was) return;
    (
      section?.querySelector<HTMLElement>(
        "[data-list-row-id] [aria-controls][tabindex='0']",
      ) ?? section?.querySelector<HTMLElement>("[data-list-status] button")
    )?.focus({ preventScroll: true });
  });

  // Rows re-sorting around the open one (a live fit re-check moves scores,
  return { sectionRef, barFocus };
}
