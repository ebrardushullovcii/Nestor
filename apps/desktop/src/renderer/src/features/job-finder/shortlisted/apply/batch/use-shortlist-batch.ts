import { useState } from "react";
import { useSelectAllCount } from "../../../lists";

import { shortlistSelectionCounts } from "./shortlist-selection-counts";
import type { ShortlistRecheck } from "../../shortlist-screen-model";
import type { ShortlistQueue } from "../../list/use-shortlist-queue";
import type { useShortlistTab } from "../../list/use-shortlist-tab";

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

function shortlistReadyCounts({
  list,
}: {
  list: ReturnType<typeof useShortlistTab>["list"];
}) {
  const readyRows = list.rows.filter(
    (row) => row.resume?.state === "ready" && row.resume.level !== "aggressive",
  );
  const readyAggressiveRows = list.rows.filter(
    (row) => row.resume?.state === "ready" && row.resume.level === "aggressive",
  );
  const readyAggressiveTotal =
    list.readyAggressiveResumeCount ?? list.statusCounts?.needs_approval ?? 0;
  const readyTotal = Math.max(
    0,
    (list.readyResumeCount ?? 0) - readyAggressiveTotal,
  );
  const bulkReadyRows = list.rows.filter((row) => row.canApplyInBulk);
  const bulkReadyTotal = list.bulkApplyReadyCount ?? 0;

  return {
    readyRows,
    readyAggressiveRows,
    readyAggressiveTotal,
    readyTotal,
    bulkReadyRows,
    bulkReadyTotal,
  };
}
