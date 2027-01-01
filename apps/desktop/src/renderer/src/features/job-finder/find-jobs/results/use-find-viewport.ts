import { type JobRow } from "@nestor/contracts";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { KeptRouteVisibilityContext } from "../../shared/layout/kept-route-visibility";
import type { useSourceView } from "./use-find-preferences";

/** How long the open row stays out of view before "Show in list" appears. */
const ACTIVE_ROW_LEFT_VIEW_DELAY_MS = 220;
export function useFindViewport(input: {
  scope: ReturnType<typeof useSourceView>;
}) {
  const { review } = input.scope;

  const visibility = useContext(KeptRouteVisibilityContext);
  // The job the screen opened by itself (the list's first row), whether the
  // person has since picked or used the open job (a row, its details), and
  // whether the list is scrolled to its top.
  const autoOpenedId = useRef<number | null>(null);
  const personPicked = useRef(false);
  const listAtTop = useRef(true);
  const visibleRows = useRef<readonly JobRow[]>([]);
  const revealActiveRef = useRef<() => void>(null);
  const [activeRowInView, setActiveRowInViewNow] = useState(true);
  // "Show in list" waits until the open row has been out of view for a
  // moment. A live rescore re-sorts the rows, and the window drawn for one
  // or two frames can miss the open row while it stays on screen: flipping
  // at once flashed the button for ~67ms (D2, D4). Back in view is at once.
  const rowLeftViewTimer = useRef<number | undefined>(undefined);
  const setActiveRowInView = useCallback((inView: boolean) => {
    if (inView) {
      if (rowLeftViewTimer.current !== undefined) {
        window.clearTimeout(rowLeftViewTimer.current);
        rowLeftViewTimer.current = undefined;
      }
      setActiveRowInViewNow(true);
      return;
    }
    if (rowLeftViewTimer.current !== undefined) return;
    rowLeftViewTimer.current = window.setTimeout(() => {
      rowLeftViewTimer.current = undefined;
      setActiveRowInViewNow(false);
    }, ACTIVE_ROW_LEFT_VIEW_DELAY_MS);
  }, []);
  useEffect(
    () => () => {
      if (rowLeftViewTimer.current !== undefined)
        window.clearTimeout(rowLeftViewTimer.current);
    },
    [],
  );
  const lastFitView = useRef("");
  // The list hook clears the previous query's rows in a layout effect.
  // Never send those outgoing review rows as the next normal viewport.
  const previousReview = useRef(review);
  return {
    visibility,
    autoOpenedId,
    personPicked,
    listAtTop,
    visibleRows,
    revealActiveRef,
    activeRowInView,
    setActiveRowInView,
    lastFitView,
    previousReview,
  };
}
