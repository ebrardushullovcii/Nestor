import { useCallback, useEffect, useMemo, useState } from "react";
import type { useFindResults } from "../results/use-find-results";
import type { useFindRoute } from "../use-find-route";
import type { useFindSelection } from "../results/use-find-selection";
import type { useFindViewport } from "../results/use-find-viewport";

export function useFindDetailPosition(input: {
  route: ReturnType<typeof useFindRoute>;
  selection: ReturnType<typeof useFindSelection>;
  results: ReturnType<typeof useFindResults>;
  viewport: ReturnType<typeof useFindViewport>;
}) {
  const { showToast } = input.route;
  const { activeId } = input.selection;
  const { list } = input.results;
  const { visibility, revealActiveRef, activeRowInView } = input.viewport;

  const [displayedJobId, setDisplayedJobId] = useState<number | null>(null);
  const isRowInList = useCallback(
    (id: number) => list.rows.some((row) => row.id === id),
    [list.rows],
  );
  const visualActiveId =
    activeId !== null && displayedJobId !== null && isRowInList(displayedJobId)
      ? displayedJobId
      : activeId;
  const activeRow = useMemo(
    () =>
      activeId !== null
        ? (list.rows.find((row) => row.id === activeId) ?? null)
        : null,
    [activeId, list.rows],
  );
  // A rescore can push the open job past the loaded prefix, where the list
  // has no index to reveal. Page only on request, keeping the current sort
  // and selection, and abandon the request if the person changes jobs/views.
  const [revealId, setRevealId] = useState<number | null>(null);
  useEffect(() => {
    if (revealId === null) return;
    if (
      revealId === activeId &&
      !list.loading &&
      !list.error &&
      !visibility.isHidden()
    ) {
      if (!activeRow && list.nextCursor !== null) {
        // The store publishes rows before releasing its in-flight page.
        // Let that read settle so a second page request isn't ignored.
        const frame = window.requestAnimationFrame(() => {
          if (!visibility.isHidden()) void list.loadMore();
        });
        return () => window.cancelAnimationFrame(frame);
      }
      if (activeRow) revealActiveRef.current?.();
      else showToast({ title: "This job is no longer in the filtered list." });
    }
    setRevealId(null);
    return undefined;
  }, [
    activeId,
    activeRow,
    list.error,
    list.loading,
    list.loadMore,
    list.nextCursor,
    revealId,
    showToast,
    visibility,
  ]);
  const showInList =
    !activeRowInView &&
    activeId !== null &&
    visualActiveId === activeId &&
    (activeRow || (list.nextCursor !== null && !list.loading && !list.error))
      ? () => {
          if (activeRow) revealActiveRef.current?.();
          else setRevealId(activeId);
        }
      : undefined;
  return {
    setDisplayedJobId,
    isRowInList,
    visualActiveId,
    activeRow,
    showInList,
  };
}
