import { type JobRow } from "@nestor/contracts";
import { useCallback, useEffect, useRef } from "react";
import { useEffectWhileKeptRouteShown } from "../../shared/layout/kept-route-visibility";
import type { useAutoOpenedJob } from "../detail/use-find-active-job";
import type { useSourceView } from "../results/use-find-preferences";
import type { useFindResults } from "../results/use-find-results";
import type { useFindSelection } from "../results/use-find-selection";
import type { useFindViewport } from "../results/use-find-viewport";

const PRIORITIZE_FIT_WINDOW = 36;
export function usePrioritizedFit(input: {
  scope: ReturnType<typeof useSourceView>;
  selection: ReturnType<typeof useFindSelection>;
  results: ReturnType<typeof useFindResults>;
  viewport: ReturnType<typeof useFindViewport>;
  openJob: ReturnType<typeof useAutoOpenedJob>;
}) {
  const { review } = input.scope;
  const { activeId } = input.selection;
  const { list } = input.results;
  const {
    visibility,
    visibleRows,
    setActiveRowInView,
    lastFitView,
    previousReview,
  } = input.viewport;
  const { activeIdRef } = input.openJob;

  const reportFitViewNow = useCallback((ids: number[]) => {
    const key = ids.join(",");
    if (key === lastFitView.current) return;
    lastFitView.current = key;
    void window.nestor.jobs.run("prioritize_fit", { ids }).catch(() => {
      if (key === lastFitView.current) lastFitView.current = "";
    });
  }, []);
  const pendingFitView = useRef<{
    ids: number[];
    frame: number | undefined;
    timer: number | undefined;
  } | null>(null);
  const cancelScheduledFitView = useCallback(() => {
    const scheduled = pendingFitView.current;
    if (!scheduled) return;
    pendingFitView.current = null;
    if (scheduled.frame !== undefined)
      window.cancelAnimationFrame(scheduled.frame);
    if (scheduled.timer !== undefined) window.clearTimeout(scheduled.timer);
  }, []);
  const reportFitView = useCallback(
    (ids: number[], immediate = false) => {
      cancelScheduledFitView();
      if (immediate || ids.length === 0) {
        reportFitViewNow(ids);
        return;
      }
      const pending: {
        ids: number[];
        frame: number | undefined;
        timer: number | undefined;
      } = {
        ids,
        frame: undefined,
        timer: undefined,
      };
      pendingFitView.current = pending;
      const flush = () => {
        if (pendingFitView.current !== pending) return;
        pendingFitView.current = null;
        if (!visibility.isHidden()) reportFitViewNow(pending.ids);
      };
      if (typeof window.requestAnimationFrame === "function") {
        pending.frame = window.requestAnimationFrame(() => {
          pending.frame = undefined;
          pending.timer = window.setTimeout(flush, 0);
        });
      } else {
        pending.timer = window.setTimeout(flush, 0);
      }
    },
    [cancelScheduledFitView, reportFitViewNow, visibility],
  );
  const prioritizeVisible = useCallback(
    (rows: readonly JobRow[], defer = false) => {
      // Visibility belongs to the list, including review and loading states
      // where fit prioritization is suspended. The range excludes overscan.
      visibleRows.current = rows;
      const currentActiveId = activeIdRef.current;
      if (rows.length > 0) {
        setActiveRowInView(
          currentActiveId === null ||
            rows.some((row) => row.id === currentActiveId),
        );
      }
      if (review || previousReview.current || list.loading) {
        reportFitView([], true);
        return;
      }
      if (visibility.isHidden()) return;
      const ids = rows
        .filter((row) => row.id !== currentActiveId)
        .map((row) => row.id);
      if (currentActiveId !== null) ids.unshift(currentActiveId);
      reportFitView(ids.slice(0, PRIORITIZE_FIT_WINDOW), !defer);
    },
    [list.loading, reportFitView, review, setActiveRowInView, visibility],
  );
  const handleVisibleRows = useCallback(
    (rows: readonly JobRow[]) =>
      prioritizeVisible(rows, lastFitView.current !== ""),
    [prioritizeVisible],
  );
  useEffect(() => {
    if (visibleRows.current.length > 0)
      prioritizeVisible(visibleRows.current, true);
  }, [activeId, prioritizeVisible]);
  useEffectWhileKeptRouteShown(() => {
    prioritizeVisible(visibleRows.current, false);
    return () => reportFitView([], true);
  }, [reportFitView]);
  return { handleVisibleRows };
}
