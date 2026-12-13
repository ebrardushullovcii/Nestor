import type { JobListPage, JobListQueryInput, JobRow } from "@nestor/contracts";
import { useEffect, useState } from "react";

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
  const queryFilter: JobListFilter =
    filter.text === undefined ? filter : { ...filter, text: normalizedText };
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
  return useStoreList<
    JobRow,
    JobListPage["counts"],
    Pick<JobListPage, "belowFloor" | "belowFloorCapped">
  >({
    key: JSON.stringify(queryFilter),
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
