import { useState } from "react";
import { useSelectAllCount } from "../../../lists";
import { shortlistReadyCounts } from "./shortlist-ready-counts";
import { shortlistSelectionCounts } from "./shortlist-selection-counts";
import type { ShortlistRecheck } from "../../shortlist-screen-model";
import type { ShortlistQueue } from "../../list/use-shortlist-queue";

export function useShortlistBatch({ rows, stages, filters }: ShortlistQueue) {
  const { list, filter, selection } = rows;
  const counts = useSelectAllCount({
    key: JSON.stringify([filter, list.counts[stages.tab]]),
    selection,
    total: list.total,
    totalCapped: list.totalCapped,
    count: () =>
      window.nestor.jobs
        .run("count_jobs", filter)
        .then((result) => result.total),
  });
  const selectedText = `${counts.selectedCount.toLocaleString()}${counts.totalCapped && selection.all ? "+" : ""}`;
  const ready = shortlistReadyCounts({ list });
  const selected = shortlistSelectionCounts({
    ...ready,
    selection,
    list,
    selectedCount: counts.selectedCount,
    shortlistStatus: filters.shortlistStatus,
  });
  const [recheckConfirm, setRecheckConfirm] = useState<ShortlistRecheck | null>(
    null,
  );
  return {
    counts: { ...counts, selectedText },
    ready,
    selected,
    recheck: { recheckConfirm, setRecheckConfirm },
  };
}
