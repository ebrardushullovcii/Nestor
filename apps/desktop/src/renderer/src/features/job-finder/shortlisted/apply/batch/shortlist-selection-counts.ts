import type { useShortlistTab } from "../../list/use-shortlist-tab";
import type { ShortlistedRow, ShortlistStatus } from "@nestor/contracts";
import { retryGroup, isUnverifiedPostingRetry } from "../shortlist-retry";
import { normalizeEmployerKey } from "@nestor/contracts";
import { isSelecting } from "../../../lists";

interface ShortlistSelectionCountsInput {
  selection: ReturnType<typeof useShortlistTab>["selection"];
  readyTotal: number;
  readyRows: ShortlistedRow[];
  readyAggressiveTotal: number;
  readyAggressiveRows: ShortlistedRow[];
  bulkReadyTotal: number;
  bulkReadyRows: ShortlistedRow[];
  list: ReturnType<typeof useShortlistTab>["list"];
  selectedCount: number;
  shortlistStatus: ShortlistStatus | undefined;
}

export function shortlistSelectionCounts({
  selection,
  readyTotal,
  readyRows,
  readyAggressiveTotal,
  readyAggressiveRows,
  bulkReadyTotal,
  bulkReadyRows,
  list,
  selectedCount,
  shortlistStatus,
}: ShortlistSelectionCountsInput) {
  const readySelected = countSelectedReady(selection, readyRows, readyTotal);
  const aggressiveSelected = countSelectedReady(
    selection,
    readyAggressiveRows,
    readyAggressiveTotal,
  );
  // Ticked rows count by bulk eligibility whether one or many are ticked.
  // Per-job retries stay on the open job's Apply in the detail pane.
  const applySelected = countSelectedReady(
    selection,
    bulkReadyRows,
    bulkReadyTotal,
  );
  const overLimit = countEmployerPacing(
    { selection, list, bulkReadyRows },
    applySelected,
  );
  const notReadyToApprove = Math.max(
    0,
    selectedCount - readySelected - aggressiveSelected,
  );
  const { selecting, retryCounts, unverifiedPostings } = shortlistRetryCounts({
    selection,
    list,
    shortlistStatus,
  });
  // Ticked jobs Write again can restart: written drafts and plain failures.
  const rewritableSelected = selecting
    ? readySelected + aggressiveSelected + Math.max(0, retryCounts.failures)
    : 0;
  const settledExcludedPostings = Math.max(
    0,
    retryCounts.postings - unverifiedPostings,
  );

  return {
    readySelected,
    aggressiveSelected,
    applySelected,
    overLimit,
    notReadyToApprove,
    selecting,
    retryCounts,
    unverifiedPostings,
    rewritableSelected,
    settledExcludedPostings,
  };
}

function countSelectedReady(
  selection: ShortlistSelectionCountsInput["selection"],
  rows: readonly ShortlistedRow[],
  total: number,
) {
  const ticks = rows.filter((row) => selection.ids.has(row.id)).length;
  return selection.all ? Math.max(0, total - ticks) : ticks;
}

function countEmployerPacing(
  {
    selection,
    list,
    bulkReadyRows,
  }: Pick<
    ShortlistSelectionCountsInput,
    "selection" | "list" | "bulkReadyRows"
  >,
  applySelected: number,
) {
  // An explicit selection is fully loaded. Select-all can span pages, so
  // don't present a partial count as the size of a company-wide batch.
  const selectedByEmployer = new Map<
    string,
    {
      company: string;
      count: number;
      remaining: number;
    }
  >();
  if (applySelected > 1 && (!selection.all || list.rows.length >= list.total)) {
    for (const row of bulkReadyRows) {
      if (!row.employerPacing || selection.ids.has(row.id) === selection.all)
        continue;
      const key = normalizeEmployerKey(row.company);
      if (!key) continue;
      const { limit, used } = row.employerPacing;
      const entry = selectedByEmployer.get(key) ?? {
        company: row.company,
        count: 0,
        remaining: Math.max(0, limit - used),
      };
      entry.count++;
      selectedByEmployer.set(key, entry);
    }
  }
  return [...selectedByEmployer.values()].filter(
    ({ count, remaining }) => count > remaining,
  );
}

function shortlistRetryCounts({
  selection,
  list,
  shortlistStatus,
}: Pick<
  ShortlistSelectionCountsInput,
  "selection" | "list" | "shortlistStatus"
>) {
  const selecting = isSelecting(selection);
  const retryCounts = { failures: 0, postings: 0 };
  if (!selecting || selection.all)
    Object.assign(retryCounts, list.resumeRetryCounts);
  if (selecting) {
    for (const row of list.rows) {
      const group = retryGroup(row);
      if (group && selection.ids.has(row.id))
        retryCounts[group] += selection.all ? -1 : 1;
    }
  }
  let unverifiedPostings = 0;
  if (!selecting || selection.all) {
    unverifiedPostings =
      shortlistStatus && shortlistStatus !== "unverified"
        ? 0
        : Math.min(retryCounts.postings, list.statusCounts?.unverified ?? 0);
  }
  if (selecting) {
    for (const row of list.rows) {
      if (isUnverifiedPostingRetry(row) && selection.ids.has(row.id))
        unverifiedPostings += selection.all ? -1 : 1;
    }
  }
  unverifiedPostings = Math.max(
    0,
    Math.min(retryCounts.postings, unverifiedPostings),
  );
  return { selecting, retryCounts, unverifiedPostings };
}
