import { type JobDetail, type JobRow } from "@nestor/contracts";
import { useCallback, useState } from "react";
import { ListRowSkeleton } from "../../lists";
import { FindJobsRow } from "./find-jobs-list";
import type { useAssistantFindContext } from "../use-find-assistant";
import type { useFindKeys } from "./use-find-moves";

export function useFindScoreOverrides() {
  const [freshScores, setFreshScores] = useState<
    ReadonlyMap<
      number,
      { fitScore: number | null; fitStale: boolean; fitSummary: string | null }
    >
  >(() => new Map());
  const handleDetailLoaded = useCallback((loaded: JobDetail) => {
    const nextScore = loaded.fit?.score ?? loaded.fitScore;
    const nextStale = loaded.fitStale === true;
    const nextSummary = loaded.fit?.summary ?? loaded.fitSummary ?? null;
    setFreshScores((prev) => {
      const cur = prev.get(loaded.id);
      if (
        cur &&
        cur.fitScore === nextScore &&
        cur.fitStale === nextStale &&
        cur.fitSummary === nextSummary
      )
        return prev;
      const next = new Map(prev);
      if (next.size > 200) next.clear();
      next.set(loaded.id, {
        fitScore: nextScore,
        fitStale: nextStale,
        fitSummary: nextSummary,
      });
      return next;
    });
  }, []);
  return { freshScores, handleDetailLoaded };
}

export function useFindRows(input: {
  currentView: ReturnType<typeof useAssistantFindContext>;
  keys: ReturnType<typeof useFindKeys>;
  scores: ReturnType<typeof useFindScoreOverrides>;
}) {
  const { latest } = input.currentView;
  const { activate, toggle } = input.keys;
  const { freshScores } = input.scores;

  const handleListRetry = useCallback(() => {
    void latest.current.list.refresh();
  }, []);
  const handleListLoadMore = useCallback(() => {
    void latest.current.list.loadMore();
  }, []);
  const renderSkeletonRow = useCallback(
    (index: number) => <ListRowSkeleton index={index} lines={2} />,
    [],
  );
  const renderRow = useCallback(
    (
      row: JobRow,
      state: Parameters<typeof FindJobsRow>[0] extends infer P
        ? Omit<P, "row" | "onActivate" | "onToggle">
        : never,
    ) => {
      const fresh = freshScores.get(row.id);
      const syncedRow =
        fresh &&
        (fresh.fitScore !== row.fitScore ||
          (row.fitStale === true && !fresh.fitStale))
          ? {
              ...row,
              ...(row.previousFitScore !== undefined
                ? {}
                : row.fitScore !== null && fresh.fitScore !== row.fitScore
                  ? { previousFitScore: row.fitScore }
                  : {}),
              fitScore: fresh.fitScore,
              fitStale: fresh.fitStale,
              fitSummary: fresh.fitSummary ?? row.fitSummary,
            }
          : row;
      return (
        <FindJobsRow
          {...state}
          onActivate={activate}
          onToggle={toggle}
          row={syncedRow}
        />
      );
    },
    [activate, freshScores, toggle],
  );
  return { handleListRetry, handleListLoadMore, renderSkeletonRow, renderRow };
}
