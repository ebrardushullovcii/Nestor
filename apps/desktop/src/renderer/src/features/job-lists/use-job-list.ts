import type { JobListPage, JobListQueryInput, JobRow } from "@nestor/contracts";
import { useEffect, useMemo, useState } from "react";

import { affectsStageCounts } from "./use-stage-counts";
import { useStoreList } from "./use-store-list";

export type JobListFilter = Omit<JobListQueryInput, "cursor" | "limit">;

function normalizeQueryText(text: string | undefined): string {
  return text ? text.trim().replace(/\s+/gu, " ") : "";
}

/** Jobs of one stage from `list_jobs`, kept current. */
export function useJobList(
  filter: JobListFilter,
  { waitingForFilter = false }: { waitingForFilter?: boolean } = {},
) {
  const normalizedText = normalizeQueryText(filter.text);
  // Keep the key and the IPC query in sync for every filter. In particular,
  // an empty source list matches nothing, while no source filter matches all.
  const { queryFilter, queryKey } = useMemo(() => {
    const queryFilter =
      filter.text === undefined ? filter : { ...filter, text: normalizedText };
    return { queryFilter, queryKey: JSON.stringify(queryFilter) };
  }, [filter, normalizedText]);
  // Clear the old selection and rows immediately, but scan large saved
  // descriptions only after typing settles. Trailing/repeated spaces keep
  // the same query key once settled; while still typing, any keystroke
  // (including a space before the next term) resets the settle timer.
  const reviewText = queryFilter.review ? normalizedText : "";
  const rawText = filter.text ?? "";
  const [settled, setSettled] = useState(reviewText);
  useEffect(() => {
    if (!reviewText || settled === reviewText) return;
    const timer = setTimeout(() => setSettled(reviewText), 180);
    return () => clearTimeout(timer);
  }, [reviewText, rawText, settled]);
  // Within one tab (and source scope), another filter, sort or search text
  // keeps the shown rows up until its own rows arrive. A review reads the
  // whole result set again and never shows the previous matches.
  const holdKey = queryFilter.review
    ? undefined
    : JSON.stringify([
        queryFilter.stage,
        queryFilter.sourceIds ?? null,
        queryFilter.firstJobId ?? null,
      ]);
  return useStoreList<
    JobRow,
    JobListPage["counts"],
    Pick<JobListPage, "belowFloor" | "belowFloorCapped">
  >({
    key: queryKey,
    holdKey,
    pauseUpdates: waitingForFilter || Boolean(reviewText && reviewText !== settled),
    refreshOn: (change) => {
      if (change.stages.includes(queryFilter.stage)) return true;
      // Revising a submitted application can put it back in Shortlisted.
      if (queryFilter.stage === "shortlisted" && change.cause === "application")
        return true;
      return affectsStageCounts(change) ? "counts" : false;
    },
    loadCounts: () => window.nestor.jobs.run("stage_counts", {}),
    load: ({ cursor, limit }) =>
      window.nestor.jobs.run("list_jobs", { ...queryFilter, cursor, limit }),
  });
}
